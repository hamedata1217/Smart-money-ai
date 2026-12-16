const fs = require('fs');

const API = 'https://cdn.tsetmc.com/api';
const BRS_KEY = process.env.BRS_API_KEY || '';
const BRS_URL = 'https://api.brsapi.ir/Tsetmc/AllSymbols.php?key=' + encodeURIComponent(BRS_KEY) + '&type=1';
const MARKET_QUERY = '?market=0&industrialGroup=&paperTypes%5B0%5D=1&paperTypes%5B1%5D=2&paperTypes%5B2%5D=3&paperTypes%5B3%5D=4&paperTypes%5B4%5D=5&paperTypes%5B5%5D=6&paperTypes%5B6%5D=7&paperTypes%5B7%5D=8&paperTypes%5B8%5D=9&showTraded=true&withBestLimits=false&hEven=0&RefID=0';
const headers = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Referer': 'https://www.tsetmc.com/',
  'Origin': 'https://www.tsetmc.com'
};
const tehranTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}).format(new Date());

async function getJson(url, timeoutMs = 18000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers, signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status + ' from ' + new URL(url).hostname);
    const data = await response.json();
    if (!data || typeof data !== 'object') throw new Error('Invalid JSON from ' + new URL(url).hostname);
    return data;
  } finally { clearTimeout(timer); }
}
const n = (o, ...keys) => {
  for (const k of keys) {
    if (o?.[k] !== undefined && o[k] !== null && o[k] !== '') {
      const v = Number(o[k]);
      if (Number.isFinite(v)) return v;
    }
  }
  return 0;
};
const arr = (o, k) => Array.isArray(o?.[k]) ? o[k] : [];
function makeReport(rows, source, extra = {}) {
  const ranked = [];
  for (const q of rows) {
    const symbol = String(q.l18 || q.lVal18AFC || q.symbol || '').trim();
    const last = n(q, 'pl', 'pDrCotVal', 'last', 'pc', 'pClosing', 'close');
    const close = n(q, 'pc', 'pClosing', 'close');
    const yesterday = n(q, 'py', 'priceYesterday');
    const volume = n(q, 'tvol', 'qTotTran5J', 'volume');
    const value = n(q, 'tval', 'qTotCap', 'value');
    const baseVolume = n(q, 'bvol', 'baseVol', 'baseVolume');
    const buyI = n(q, 'Buy_I_Volume', 'buy_I_Volume', 'buyIVolume');
    const sellI = n(q, 'Sell_I_Volume', 'sell_I_Volume', 'sellIVolume');
    const buyN = n(q, 'Buy_N_Volume', 'buy_N_Volume', 'buyNVolume');
    const sellN = n(q, 'Sell_N_Volume', 'sell_N_Volume', 'sellNVolume');
    const buyCount = n(q, 'Buy_CountI', 'buy_CountI', 'buyCountI');
    const sellCount = n(q, 'Sell_CountI', 'sell_CountI', 'sellCountI');
    if (!symbol || last <= 0 || volume <= 0 || !(buyI || sellI || buyN || sellN)) continue;
    const retailNet = (buyI - sellI) * last;
    const legalNet = (buyN - sellN) * last;
    const power = buyCount > 0 && sellCount > 0 && sellI > 0
      ? (buyI / buyCount) / (sellI / sellCount) : 0;
    const changePct = yesterday > 0 ? (last / yesterday - 1) * 100 : 0;
    const volumeRatio = baseVolume > 0 ? volume / baseVolume : 0;
    let score = 0;
    if (retailNet > 0) score += 2;
    if (legalNet > 0) score += 1;
    if (power >= 1.5) score += 2; else if (power >= 1.15) score += 1;
    if (volumeRatio >= 1.5) score += 2; else if (volumeRatio >= 1) score += 1;
    if (changePct > 0 && changePct < 4.5) score += 1;
    if (value >= 50000000000) score += 1;
    ranked.push({
      symbol, last, close, volume, value,
      retailNet: Math.round(retailNet), legalNet: Math.round(legalNet),
      retailNetVolume: buyI - sellI, legalNetVolume: buyN - sellN,
      power: Number(power.toFixed(2)), changePct: Number(changePct.toFixed(2)),
      volumeRatio: Number(volumeRatio.toFixed(2)), score,
      flowMethod: 'estimated net investor volume × last price'
    });
  }
  if (!ranked.length) throw new Error(source + ' responded, but no usable rows with investor-flow data were found.');
  ranked.sort((a, b) => b.score - a.score || b.retailNet - a.retailNet);
  const candidates = ranked.filter(x => x.score >= 5).slice(0, 20);
  return {
    status: 'ok', generatedAt: new Date().toISOString(), tehranTime,
    source, flowUnit: 'rial',
    flowMethod: 'estimated net investor volume × last traded price; estimate, not exact cash settlement',
    marketRows: rows.length, clientRows: extra.clientRows ?? rows.length,
    matchedRows: ranked.length,
    retailNetPositive: ranked.filter(x => x.retailNet > 0).length,
    legalNetPositive: ranked.filter(x => x.legalNet > 0).length,
    candidates
  };
}
async function fromBRS() {
  if (!BRS_KEY) throw new Error('BRS_API_KEY is not configured in GitHub repository secrets.');
  const data = await getJson(BRS_URL, 25000);
  const rows = Array.isArray(data) ? data : arr(data, 'data').length ? data.data : arr(data, 'symbols');
  if (!Array.isArray(rows) || !rows.length) throw new Error('BRSApi returned an empty or unexpected response.');
  return makeReport(rows, 'BRSApi.ir · TSETMC market feed');
}
async function fromTSETMC() {
  const [market, clients] = await Promise.all([
    getJson(API + '/ClosingPrice/GetMarketWatch' + MARKET_QUERY, 20000),
    getJson(API + '/ClientType/GetClientTypeAll', 20000)
  ]);
  const quotes = arr(market, 'marketwatch');
  const flows = arr(clients, 'clientTypeAllDto');
  if (!quotes.length || !flows.length) throw new Error('TSETMC market-watch or investor-flow feed returned no rows.');
  const byId = new Map(flows.map(x => [String(x.insCode ?? x.inscode ?? ''), x]));
  const rows = quotes.map(q => {
    const f = byId.get(String(q.insCode ?? q.inscode ?? ''));
    if (!f) return null;
    return {
      l18: q.lVal18AFC || q.l18, pl: q.pDrCotVal || q.pl, pc: q.pClosing || q.pc,
      py: q.priceYesterday || q.py, tvol: q.qTotTran5J || q.tvol,
      tval: q.qTotCap || q.tval, bvol: q.baseVol || q.baseVolume,
      Buy_I_Volume: f.buy_I_Volume, Sell_I_Volume: f.sell_I_Volume,
      Buy_N_Volume: f.buy_N_Volume, Sell_N_Volume: f.sell_N_Volume,
      Buy_CountI: f.buy_CountI, Sell_CountI: f.sell_CountI
    };
  }).filter(Boolean);
  return makeReport(rows, 'TSETMC public API', { clientRows: flows.length });
}
async function main() {
  const failures = [];
  for (const [name, loader] of [['BRSApi', fromBRS], ['TSETMC', fromTSETMC]]) {
    try {
      const report = await loader();
      if (failures.length) report.fallbackNote = failures.join(' | ');
      fs.mkdirSync('docs/data', { recursive: true });
      fs.writeFileSync('docs/data/daily-scan.json', JSON.stringify(report, null, 2) + '\n');
      console.log('Published', report.source, ':', report.matchedRows, 'symbols matched;', report.candidates.length, 'shortlisted.');
      return;
    } catch (e) {
      failures.push(name + ': ' + String(e?.message || e));
      console.error(failures[failures.length - 1]);
    }
  }
  throw new Error(failures.join(' || '));
}
main().catch(error => {
  const failure = {
    status: 'error', generatedAt: new Date().toISOString(), tehranTime,
    source: 'BRSApi / TSETMC', error: String(error?.message || error),
    marketRows: 0, clientRows: 0, matchedRows: 0,
    retailNetPositive: 0, legalNetPositive: 0, candidates: []
  };
  fs.mkdirSync('docs/data', { recursive: true });
  fs.writeFileSync('docs/data/daily-scan.json', JSON.stringify(failure, null, 2) + '\n');
  console.error('No valid live data source. Empty report published; no stale prices or fabricated picks.');
  process.exitCode = 1;
});
