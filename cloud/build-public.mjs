import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

const [source='.',output='.local-run/public-site']=process.argv.slice(2);
const read=path=>readFile(join(source,path),'utf8');
const [html,portfolio,latest,news]=await Promise.all(
  ['dashboard.html','portfolio.mjs','latest.md','latest_news.json'].map(read));
const reportDate=report=>report.match(/^目标行情日 (\d{4}-\d{2}-\d{2})/m)?.[1];
const complete=report=>/^采集结果 各数据源已响应/m.test(report);
const attempted=reportDate(latest);
if(!attempted)throw Error('日报缺少明确的行情日期');
let report=latest;
if(!complete(report)){
  for(let index=1;index<=14;index++){
    const day=new Date(Date.parse(attempted+'T00:00Z')-index*86400000).toISOString().slice(0,10);
    const candidate=await read('reports/'+day+'.md').catch(error=>{if(error.code!=='ENOENT')throw error;return '';});
    if(reportDate(candidate)===day&&complete(candidate)){report=candidate;break;}
  }
}
const folderFor=value=>value.match(/data\/(\d{4}-\d{2}-\d{2})\//)?.[1];
const date=folderFor(report);
const target=reportDate(report),updated=report.match(/^生成时间（北京时间） ([^\r\n]+)/m)?.[1];
if(!date||!target||!updated)throw Error('日报路径或日期缺失');
const [market,turnover,status,attempt_status]=await Promise.all([
  read('data/'+date+'/market.csv'),read('data/'+date+'/turnover.csv'),read('data/'+date+'/status.csv'),
  read('data/'+folderFor(latest)+'/status.csv')]);
const snapshot={date,target,updated,market,turnover,status,attempt_status,attempted,
  retained:report!==latest,failed:!complete(latest),last_success:complete(report)?updated:null};
const explicitReplace=(content,original,replacement)=>{
  if(!content.includes(original))throw Error('看板接口已变更：'+original);
  return content.replace(original,replacement);
};
let page=explicitReplace(html,"from '/portfolio.mjs'","from './portfolio.mjs'");
page=explicitReplace(page,"const next=Object.hasOwn(pageTitles,requested)?requested:'assets';",
  "const next=Object.hasOwn(pageTitles,requested)?requested:'market';");
page=explicitReplace(page,"fetch('/snapshot')","fetch('./snapshot.json',{cache:'no-store'})");
page=explicitReplace(page,"fetch('/news-snapshot',refresh?{method:'POST',headers:{'X-News-Refresh':'1'}}:{})",
  "fetch('./latest_news.json',{cache:'no-store'})");
page=explicitReplace(page,"const snapshot=await response.json();",`const snapshot=await response.json();
  const bj=new Date(Date.now()+28800000).toISOString();
  let tradingDay=bj.slice(0,10);
  const priorCalendarDay=d=>new Date(Date.parse(d+'T00:00Z')-86400000).toISOString().slice(0,10);
  if(bj.slice(11,16)<'19:10')tradingDay=priorCalendarDay(tradingDay);
  const closures=[['01-01','01-03'],['02-15','02-23'],['04-04','04-06'],['05-01','05-05'],['06-19','06-21'],['09-25','09-27'],['10-01','10-07']];
  while([0,6].includes(new Date(tradingDay+'T00:00Z').getUTCDay())||
    (tradingDay.startsWith('2026-')&&closures.some(([from,to])=>tradingDay.slice(5)>=from&&tradingDay.slice(5)<=to)))tradingDay=priorCalendarDay(tradingDay);
  snapshot.expected=tradingDay.startsWith('2026-')?tradingDay:null;
  snapshot.stale=snapshot.expected? snapshot.target<snapshot.expected : null;`);
page=explicitReplace(page,"const response=await fetch(url), data=await response.json();",
  "throw new Error('静态版展示已归档的 A 股行情和新闻，实时查询请使用本地看板。'); const response=await fetch(url), data=await response.json();");
page=explicitReplace(page,'id="syncPortfolio">同步持仓至私有 GitHub','id="syncPortfolio" hidden>同步持仓至私有 GitHub');
page=explicitReplace(page,'id="syncPortfolioStatus" role="status"></small>','id="syncPortfolioStatus" role="status">公开静态版 · 持仓同步在本地看板操作</small>');
page=page.replace('</head>',`<style>@media(max-width:700px){input,select,textarea{font-size:16px}.holdingForm input,.holdingForm select{min-width:0;width:100%}}</style></head>`);
const module=page.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
if(!module)throw Error('看板 JavaScript 缺失');
execFileSync(process.execPath,['--input-type=module','--check'],{input:module,stdio:['pipe','inherit','inherit']});
JSON.parse(news);
await mkdir(output,{recursive:true});
await Promise.all([
  writeFile(join(output,'index.html'),page),writeFile(join(output,'snapshot.json'),JSON.stringify(snapshot)),
  writeFile(join(output,'latest_news.json'),news),writeFile(join(output,'latest.md'),report),
  copyFile(join(source,'portfolio.mjs'),join(output,'portfolio.mjs')),writeFile(join(output,'.nojekyll'),'')
]);
