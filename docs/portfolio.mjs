const epsilon = 1e-8;
export const assetKey = row => [row.type, row.type === 'fund' ? '' : row.market, row.code, row.currency].join('/');
export const portfolioAccount = row => row.type === 'fund' ? 'outside' : 'inside';

export function replayLedger(records) {
  const books = new Map();
  for (const row of [...records].sort((a,b)=>a.date.localeCompare(b.date))) {
    const key = row.account + '/' + row.currency;
    if (!books.has(key)) books.set(key,{cash:0, funding:false, realized:0, assets:new Map(), invalid:[]});
    const book = books.get(key);
    if (row.kind === 'deposit' || row.kind === 'withdrawal') {
      book.cash += row.kind === 'deposit' ? row.amount : -row.amount;
      if (row.kind === 'deposit') book.funding = true;
      continue;
    }
    if (row.kind === 'dividend' || row.kind === 'fee') {
      const amount = row.kind === 'dividend' ? row.amount : -row.amount;
      book.cash += amount;book.realized += amount;continue;
    }
    const id = assetKey(row), previous = book.assets.get(id) || {...row, quantity:0, basis:0};
    if (row.kind === 'buy') {
      previous.quantity += row.quantity;previous.basis += row.quantity * row.price;
      book.cash -= row.quantity * row.price;
    } else {
      if (row.quantity > previous.quantity + epsilon) {
        book.invalid.push(row.date + ' ' + row.code + ' 缺少买入记录');continue;
      }
      const basis = previous.basis * Math.min(1,row.quantity/previous.quantity);
      const proceeds = row.quantity * row.price;
      previous.quantity -= row.quantity;previous.basis -= basis;
      if(previous.quantity < epsilon){previous.quantity=0;previous.basis=0;}
      book.cash += proceeds;book.realized += proceeds-basis;
    }
    book.assets.set(id,previous);
  }
  return books;
}

export function valueBook(book, price) {
  let market = 0, open = 0, missing = 0;
  for (const [key, asset] of book.assets) {
    if (!asset.quantity) continue;
    const value = price(key);
    if (!Number.isFinite(value) || value <= 0) {missing++;continue;}
    market += value*asset.quantity;
    open += value*asset.quantity-asset.basis;
  }
  return {market,open,missing,realized:book.realized,total:missing||book.invalid.length?null:open+book.realized};
}

export function portfolioHistory(records, prices, date) {
  if (!records.length) return [];
  const first = records.reduce((a,b)=>a<b.date?a:b.date,records[0].date);
  const dates = new Set(records.map(row=>row.date));
  for(const bars of prices.values()) for(const day of bars.keys()) if(day>=first&&day<=date) dates.add(day);
  let previous = 0;
  return [...dates].sort().map(day=>{
    const books=replayLedger(records.filter(row=>row.date<=day));
    const values=[...books.values()].map(book=>valueBook(book,key=>prices.get(key)?.get(day)));
    const total=values.some(value=>value.total===null)?null:values.reduce((sum,value)=>sum+value.total,0);
    const funded=[...books.values()].every(book=>book.funding&&book.cash>=-0.01);
    const assets=total===null||!funded?null:[...books.values()].reduce((sum,book,i)=>sum+book.cash+values[i].market,0);
    const daily=total===null||previous===null?null:total-previous;
    previous=total;return {day,total,daily,assets};
  });
}
