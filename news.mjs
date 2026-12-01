import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { news } from './sources.mjs';

const topics = [
  ['宏观政策', '宏观政策'], ['A股', 'A股'], ['海外科技', '海外科技'],
  ...['半导体设备','存储芯片','CPO','PCB','通信','算力'].map(name => [name,name]),
];
const week = 7*86400000;
const safe = text => String(text).replace(/[\r\n]/g,' ').replace(/[&<>\[\]()\x60*_\\]/g,c=>'&#'+c.charCodeAt(0)+';');
const beijing = timestamp => new Date(Date.parse(timestamp)+28800000).toISOString().slice(0,19).replace('T',' ');

export function mergeNews(items, now) {
  const byUrl=new Map(), byTitle=new Map(), articles=[];
  for(const row of [...items].sort((a,b)=>String(b.published_at).localeCompare(String(a.published_at)))){
    const time=Date.parse(row.published_at);
    if(!Number.isFinite(time)||time>now||time<now-week||!row.title||!row.source||!row.category)continue;
    let url;
    try{url=new URL(row.url);}catch{continue;}
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)continue;
    url.hash='';
    for(const key of [...url.searchParams.keys()])if(/^(utm_|spm$|from$)/i.test(key))url.searchParams.delete(key);
    url.searchParams.sort();
    const canonical=url.hostname+url.pathname+url.search;
    const titleKey=[row.source,row.title].map(s=>s.normalize('NFKC').replace(/[\p{P}\s]+/gu,'').toLowerCase()).join('/');
    const duplicate=byUrl.get(canonical)||byTitle.get(titleKey);
    const article=duplicate??{...row,url:url.href,published_at:new Date(time).toISOString()};
    if(duplicate){
      article.category=[...new Set((article.category+'、'+row.category).split('、'))].join('、');
      if(article.url.startsWith('https://news.google.com/')&&!url.hostname.endsWith('google.com'))article.url=url.href;
    }else articles.push(article);
    byUrl.set(canonical,article);byTitle.set(titleKey,article);
  }
  return articles;
}

export async function collectNews({now=new Date(), previous=[], fetchNews=news}={}){
  const statuses=[], results=[];
  for(const [name,query] of topics){
    try{
      const rows=await fetchNews(query,now);
      results.push(...rows.map(row=>({...row,category:name})));
      statuses.push({name,status:rows.length?'已获取':'暂无合格条目'});
    }catch(error){statuses.push({name,status:'失败',detail:error.cause?.code||error.message});}
  }
  const articles=mergeNews([...results,...previous],now);
  const failed=statuses.filter(row=>row.status==='失败').length;
  return {updated_at:now.toISOString(),status:failed===topics.length?'失败':failed?'部分失败':results.length?'正常':'暂无合格条目',
    retained:previous.length>0&&failed>0,statuses,articles};
}

function markdown(result){
  return ['# 最新新闻','', '采集时间（北京时间） '+beijing(result.updated_at),
    '采集状态 '+result.status+' · 近七天 '+result.articles.length+' 条。',
    '保留过去七天已获取的条目，发布时间以来源为准。Google 新闻备用条目使用来源跳转页。','',
    ...result.articles.map(row=>'- '+beijing(row.published_at)+' · '+safe(row.category)+' · '+safe(row.source)+' · ['+safe(row.title)+'](<'+row.url+'>)'),
    '', '## 分类采集状态','',...result.statuses.map(row=>'- '+safe(row.name+' · '+row.status+(row.detail?' · '+row.detail:''))),''].join('\n');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const root=process.argv[2]||'.';
  await mkdir(root,{recursive:true});
  let previous=[];
  try{previous=JSON.parse(await readFile(join(root,'latest_news.json'),'utf8')).articles;}
  catch(error){if(error.code!=='ENOENT')throw error;}
  const result=await collectNews({previous});
  for(const [name,content] of [['latest_news.json',JSON.stringify(result,null,2)+'\n'],['latest_news.md',markdown(result)]]){
    const file=join(root,name),temp=file+'.tmp';
    await writeFile(temp,content,'utf8');await rename(temp,file);
  }
  console.log(JSON.stringify({status:result.status,count:result.articles.length}));
  if(result.status==='失败')process.exitCode=2;
}
