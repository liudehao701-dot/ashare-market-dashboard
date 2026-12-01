const historyHosts = ['push2his.eastmoney.com', '7.push2his.eastmoney.com', '91.push2his.eastmoney.com'];

export async function request(url, format = 'json') {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response[format]();
    } catch (error) {
      if (attempt || error.message === 'HTTP 429' || error.message === 'HTTP 403') throw error;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
}

export function boardDirectory() {
  // 东方财富目录已核对的板块标识。日线响应仍校验代码。
  return [
    { f12: 'BK1128', f14: 'CPO概念' },
    { f12: 'BK0877', f14: 'PCB' },
    { f12: 'BK1134', f14: '算力概念' },
    { f12: 'BK0448', f14: '通信设备' },
    { f12: 'BK1137', f14: '存储芯片' },
  ];
}

export async function history(secid, start, end, {requireLatest = false} = {}) {
  const params = new URLSearchParams({ secid, fields1: 'f1,f2,f3,f4,f5',
    fields2: 'f51,f52,f53,f54,f55,f56,f57,f58,f59', klt: 101, fqt: 0,
    beg: start.replaceAll('-', ''), end: end.replaceAll('-', '') });
  const errors = [];
  let latest;
  for (const host of historyHosts) {
    try {
      const { data } = await request('https://' + host + '/api/qt/stock/kline/get?' + params);
      if (data?.code !== secid.split('.')[1] || !data.klines?.length) throw new Error('日线为空或代码不匹配');
      const date = data.klines.at(-1).split(',')[0];
      if (!requireLatest || date === end) return data.klines;
      if (!latest || date > latest.at(-1).split(',')[0]) latest = data.klines;
    } catch (error) {
      if (error.message === 'HTTP 429' || error.message === 'HTTP 403') break;
      errors.push(host + ' ' + (error.cause?.code ?? error.message));
    }
  }
  if (latest) return latest;
  throw new Error(errors.join('；') || '行情服务拒绝或限流');
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function tag(xml, name) {
  const raw = xml.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>'))?.[1] ?? '';
  return raw.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, value) => {
      if (value[0] !== '#') return entities[value] ?? whole;
      const code = value[1] === 'x' ? parseInt(value.slice(2), 16) : Number(value.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });
}

export function parseNews(xml, now) {
  if (!/<rss\b/i.test(xml) || !/<\/rss>/i.test(xml)) throw new Error('RSS 格式异常');
  const records = [];
  for (const [item] of xml.matchAll(/<item>[\s\S]*?<\/item>/g)) {
    const title = tag(item, 'title');
    const source = tag(item, 'source');
    const url = tag(item, 'link');
    const time = Date.parse(tag(item, 'pubDate'));
    if (!title || !source || !/^https:\/\/news\.google\.com\/rss\/articles\/[\w%-]+(?:\?[^\s<>]*)?$/.test(url)
      || !Number.isFinite(time) || time > now || time < now - 7 * 86400000) continue;
    records.push({ published_at: new Date(time).toISOString(), source, title, url });
  }
  return records.sort((a, b) => b.published_at.localeCompare(a.published_at)).slice(0, 8);
}

export async function news(query, now) {
  const keyword = query.replace(/ \(.+$/, '').replace(/^\(.+$/, '资本市场 政策');
  const cb = 'researchNews';
  const search = new URLSearchParams({ cb, param: JSON.stringify({
    uid: '', keyword, type: ['cmsArticleWebOld'], client: 'web', clientType: 'web',
    clientVersion: 'curr', param: { cmsArticleWebOld: {
      searchScope: 'default', sort: 'time', pageIndex: 1, pageSize: 20, preTag: '', postTag: '',
    } },
  }) });
  try {
    const body = await request('https://search-api-web.eastmoney.com/search/jsonp?' + search, 'text');
    const payload = body.trim().match(/^researchNews\(([\s\S]*)\);?$/)?.[1];
    if (!payload) throw new Error('东方财富新闻格式异常');
    const rows = JSON.parse(payload).result?.cmsArticleWebOld;
    if (!Array.isArray(rows)) throw new Error('东方财富新闻记录格式异常');
    const articles = rows.flatMap(row => {
      const date = String(row.date);
      const time = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(date)
        ? Date.parse(date.replace(' ', 'T') + '+08:00') : NaN;
      const url = row.url || row.articleUrl;
      if (!row.title || !row.mediaName || !/^https?:\/\/[^\s<>]+$/.test(url)
        || !Number.isFinite(time) || time > now || time < now - 7 * 86400000) return [];
      return [{ published_at: new Date(time).toISOString(), source: row.mediaName, title: row.title, url }];
    });
    if (articles.length) return articles.sort((a, b) => b.published_at.localeCompare(a.published_at)).slice(0, 8);
  } catch (error) {
    console.warn('东方财富新闻 ' + keyword + '：' + error.message);
  }
  const params = new URLSearchParams({ q: query + ' when:7d', hl: 'zh-CN', gl: 'CN', ceid: 'CN:zh-Hans' });
  return parseNews(await request('https://news.google.com/rss/search?' + params, 'text'), now);
}
