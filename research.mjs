import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as feeds from './sources.mjs';

const indices = [
  ['上证指数', '1.000001'], ['深证成指', '0.399001'], ['创业板指', '0.399006'],
  ['科创50', '1.000688'], ['沪深300', '1.000300'], ['深证综指', '0.399106'],
  ['半导体设备（含材料）', '2.931743'],
];
const themes = [['CPO', 'CPO概念'], ['PCB', 'PCB'], ['算力', '算力概念'],
  ['通信', '通信设备'], ['存储芯片', '存储芯片']];
const closures = [['01-01', '01-03'], ['02-15', '02-23'], ['04-04', '04-06'],
  ['05-01', '05-05'], ['06-19', '06-21'], ['09-25', '09-27'], ['10-01', '10-07']];
const dayMs = 86400000;
const iso = date => date.toISOString().slice(0, 10);
const shift = (date, days) => iso(new Date(Date.parse(date) + days * dayMs));
const previousSession = date => {
  let day = shift(date,-1);
  while (session(day) === '休市') day = shift(day,-1);
  return day;
};
const validDay = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && iso(new Date(date)) === date;

export function session(date) {
  if ([0, 6].includes(new Date(date).getUTCDay())) return '休市';
  if (!date.startsWith('2026-')) return '待行情确认';
  return closures.some(([a, b]) => date.slice(5) >= a && date.slice(5) <= b) ? '休市' : '交易日';
}
export function scheduledTarget(now = new Date()) {
  const clock = new Date(now.getTime() + 8 * 3600000);
  const today = iso(clock);
  return clock.getUTCHours() < 16 ? previousSession(today) : today;
}

export function metrics(lines, start, end) {
  const rows = lines.map(line => {
    const [date, ...values] = line.split(',');
    const [open, close, high, low, volume, amount_cny, , source_change_pct] = values.map(value => value.trim() ? Number(value) : NaN);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || iso(new Date(date)) !== date
      || ![open, close, high, low, volume, amount_cny].every(Number.isFinite)
      || low <= 0 || low > Math.min(open, close) || high < Math.max(open, close) || volume <= 0 || amount_cny <= 0) {
      throw new Error('日线字段异常');
    }
    return { date, open, close, high, low, volume, amount_cny, source_change_pct };
  }).filter(row => row.date <= end).sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length || new Set(rows.map(row => row.date)).size !== rows.length) throw new Error('日线为空或日期重复');
  let peak = 0;
  let worst = 0;
  return rows.map((row, i) => {
    if (row.date >= start) peak = Math.max(peak, row.close);
    const drawdown_pct = peak ? (row.close / peak - 1) * 100 : null;
    if (drawdown_pct !== null) worst = Math.min(worst, drawdown_pct);
    const averages = Object.fromEntries([5, 10, 20, 60].map(n => ['ma' + n,
      i + 1 < n ? null : rows.slice(i + 1 - n, i + 1).reduce((sum, bar) => sum + bar.close, 0) / n]));
    const change = key => i ? (row[key] / rows[i - 1][key] - 1) * 100 : null;
    return { ...row, ...averages, change_pct: change('close'), volume_change_pct: change('volume'),
      drawdown_pct, max_drawdown_pct: worst };
  }).filter(row => row.date >= start);
}

const barFields = 'date open close high low volume amount_cny ma5 ma10 ma20 ma60 change_pct volume_change_pct drawdown_pct max_drawdown_pct source_change_pct'.split(' ');
export function csv(fields, records) {
  return [fields.join(','), ...records.map(row => fields.map(key => {
    let value = row[key] ?? '';
    if (typeof value === 'string' && /^[\s]*[=+@-]/.test(value)) value = "'" + value;
    return '"' + String(value).replaceAll('"', '""') + '"';
  }).join(','))].join('\n') + '\n';
}
const fmt = (value, digits = 2) => Number.isFinite(value) ? value.toFixed(digits) : '—';
const safe = value => String(value).replace(/[\r\n]/g, ' ').replace(/[&<>|\[\]()`*_\\]/g,
  char => '&#' + char.charCodeAt(0) + ';');
const failure = error => error.cause?.code ? error.message + ' (' + error.cause.code + ')' : error.message;

export async function run({ now = new Date(), scheduled = false, targetDate, output = '.', source = feeds } = {}) {
  const clock = new Date(now.getTime() + 8 * 3600000);
  const today = iso(clock);
  const calendar = session(today);
  const target = targetDate ?? (calendar !== '休市' && clock.getUTCHours() >= 16 ? today : previousSession(today));
  if (!validDay(target) || target > today || (target === today && clock.getUTCHours() < 16))
    throw new Error('目标日期无效或尚未收盘采集');
  if (session(target) === '休市' || (scheduled && !targetDate && calendar === '休市')) return { skipped: true };
  const start = shift(target, -365);
  const market = [];
  const statuses = [];
  const save = async (path, content) => {
    const file = join(output, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file + '.tmp', content, 'utf8');
    await rename(file + '.tmp', file);
  };
  const collect = async ([name, code, definition = name]) => {
    let data = [];
    let detail = '';
    try {
      if (!code) throw new Error('目录中未唯一匹配板块 ' + definition);
      data = metrics(await source.history(code, shift(start, -120), target, {requireLatest:true}), start, target);
      if (!data.length) throw new Error('近一年区间内无数据');
    } catch (error) {
      detail = failure(error);
    }
    const row = data.at(-1);
    const large = Math.abs(row?.change_pct) >= 8;
    const agrees = Number.isFinite(row?.source_change_pct) && Math.abs(row.change_pct-row.source_change_pct) <= 0.06;
    const abnormal = row?.date === target && (data.at(-2)?.date !== previousSession(target) || !Number.isFinite(row.change_pct) ||
      (Number.isFinite(row.source_change_pct) && !agrees) || (large && !agrees));
    if (abnormal) detail = '前交易日缺失或相邻收盘计算值与来源涨跌幅无法核对，目标日已隔离';
    else if (data.length && data[0].date > shift(start, 10)) detail = '历史起点缺失或序列上市较晚';
    else if (large && agrees) detail = '大幅波动，已核对来源涨跌幅及相邻交易日收盘';
    const status = !row ? '失败' : row.date !== target ? '滞后或目标日未交易' : abnormal ? '异常待核验'
      : data[0].date > shift(start,10) ? '历史覆盖不足' : '目标日已获取';
    statuses.push({ category: '行情', name, definition, code, status, data_date: row?.date, detail });
    data.filter(bar=>!abnormal||bar.date!==target).forEach(bar => market.push({ name, definition, code, ...bar }));
    return { name, definition, code, status, ...(row?.date===target&&!abnormal?row:{date:row?.date}) };
  };
  const quotes = [];
  quotes.push(...await Promise.all(indices.map(collect)));
  try {
    const directory = await source.boardDirectory();
    quotes.push(...await Promise.all(themes.map(([name,definition]) => {
      const matches = directory.filter(row => row.f14 === definition);
      return collect([name, matches.length === 1 ? '90.' + matches[0].f12 : '', definition]);
    })));
  } catch (error) {
    for (const [name, definition] of themes) {
      statuses.push({ category: '行情', name, definition, status: '失败', detail: '东方财富板块目录：' + failure(error) });
      quotes.push({ name, definition, status: '失败' });
    }
  }
  const marketTotals = new Map(market.filter(row => row.name === '上证指数')
    .map(row => [row.date, { date: row.date, sh_amount_cny: row.amount_cny }]));
  for (const row of market.filter(bar => bar.name === '深证综指')) {
    const total = marketTotals.get(row.date);
    if (total) Object.assign(total, { sz_amount_cny: row.amount_cny, total_amount_cny: total.sh_amount_cny + row.amount_cny });
  }
  const totals = [...marketTotals.values()].filter(row => row.total_amount_cny !== undefined);
  const order = new Map(quotes.map((quote,index)=>[quote.name,index]));
  statuses.sort((a,b)=>order.get(a.name)-order.get(b.name));
  market.sort((a,b)=>order.get(a.name)-order.get(b.name)||a.date.localeCompare(b.date));
  const degraded = statuses.some(s => s.status !== '目标日已获取');
  const dataset = 'data/' + target;
  const report = [
    '# A 股市场研究日报', '',
    '生成时间（北京时间） ' + clock.toISOString().replace('T', ' ').slice(0, 19),
    '目标行情日 ' + target + '。目标交易日历状态：' + session(target) + '。',
    '采集结果 ' + (degraded ? '有缺失或滞后，详见下方采集状态。' : '各数据源已响应，实际日期见下表。'), '',
    '沪深成交额参考值（亿元） ' + fmt(totals.find(row => row.date === target)?.total_amount_cny / 1e8)
      + '。口径为上证指数与深证综指同日成交额之和，包含指数口径内证券。', '',
    '## 指数与板块日线', '',
    '| 项目 | 数据口径 | 代码 | 行情日 | 状态 | 收盘 | 涨跌% | 成交额（亿元） | 量变% | MA5 | MA10 | MA20 | MA60 | 区间最大回撤% |',
    '|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...quotes.map(q => '| ' + [q.name, q.definition, q.code ?? '—', q.date ?? '—', q.status,
      fmt(q.close), fmt(q.change_pct), fmt(q.amount_cny / 1e8), fmt(q.volume_change_pct),
      fmt(q.ma5), fmt(q.ma10), fmt(q.ma20), fmt(q.ma60), fmt(q.max_drawdown_pct)].map(safe).join(' | ') + ' |'),
    '', '量变为相对前一条日线的成交量变化。回撤按近一年区间内收盘峰值计算。半导体设备使用中证半导体材料设备主题指数。', '',
    '新闻见 独立新闻快照 latest_news.md。', '',
    '## 采集状态', '',
    ...statuses.map(s => '- ' + safe(s.category + ' / ' + s.name + ' · ' + s.status + (s.detail ? ' · ' + s.detail : ''))),
    '', 'CSV 目录 `' + dataset + '/`，包括行情、沪深成交额和状态。行情来源为东方财富。', '',
  ].join('\n');
  await save(dataset + '/market.csv', csv(['name', 'definition', 'code', ...barFields], market));
  await save(dataset + '/turnover.csv', csv(['date', 'sh_amount_cny', 'sz_amount_cny', 'total_amount_cny'], totals));
  await save(dataset + '/status.csv', csv(['category', 'name', 'definition', 'code', 'status', 'data_date', 'detail'], statuses));
  await save('reports/' + target + '.md', report);
  await save('latest.md', report);
  return { skipped: false, degraded, rows: market.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outputIndex = process.argv.indexOf('--output');
  const targetIndex = process.argv.indexOf('--target');
  const result = await run({ scheduled: process.argv.includes('--scheduled'),
    targetDate: targetIndex < 0 ? undefined : process.argv[targetIndex + 1],
    output: outputIndex < 0 ? '.' : process.argv[outputIndex + 1] });
  console.log(JSON.stringify(result));
  if (result.degraded) process.exitCode = 2;
}
