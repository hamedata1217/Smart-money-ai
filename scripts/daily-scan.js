const fs = require('fs');

const ROOT = 'https://raw.githubusercontent.com/alitamizi/tse-data/main/data';
const tehranNow = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}).format(new Date());

async function fetchText(url) {
  let last;
  for (let i = 1; i <= 4; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const r = await fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), {
        signal: controller.signal,
        headers: { 'User-Agent': 'SmartMoneyAI/1.0', 'Accept': 'text/plain,application/json,*/*' },
        cache: 'no-store'
      });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from ' + new URL(url).hostname);
      return await r.text();
    } catch (e) {
      last = e;
      console.error('Feed attempt ' + i + ' failed:', e.message);
      if (i < 4) await new Promise(resolve => setTimeout(resolve, i * 1500));
    } finally { clearTimeout(timer); }
  }
  throw new Error('Could not read market mirror: ' + String(last?.message || last));
}
function csvLine(line) {
  const out = []; let value = ''; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (c === ',' && !quoted) { out.push(value); value = ''; }
    else value += c;
  }
  out.push(value);
  return out;
}
const num = v => {
  if (v == null || v === '' || v === '-') return 0;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};
const field = (row, ix, name) => num(row[ix[name]]);
const normalize = s => String(s || '').replace(/\u064A/g, 'ی').replace(/\u0643/g, 'ک').trim();

async function main() {
  const [metaText, csvText] = await Promise.all([
    fetchText(ROOT + '/meta.json'),
    fetchText(ROOT + '/latest.csv')
  ]);
  const meta = JSON.parse(metaText);
  const lines = csvText.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (lines.length < 3) throw new Error('Market CSV has too few rows.');
  const headers = csvLine(lines[0]);
  const ix = Object.fromEntries(headers.map((h, i) => [h.trim(), i]));
  const required = ['نماد','نوع','آخرین معامله','قیمت پایانی','درصد تغییر پایانی','حجم معاملات','ارزش معاملات','ورود پول حقیقی','قدرت خریدار حقیقی','ارزش خرید حقوقی','ارزش فروش حقوقی','میانگین حجم ماه'];
  const missing = required.filter(k => ix[k] === undefined);
  if (missing.length) throw new Error('CSV schema missing columns: ' + missing.join(', '));

  const fetchedAt = Date.parse(meta.fetched_at_utc || '');
  if (!Number.isFinite(fetchedAt)) throw new Error('Feed timestamp missing or invalid.');
  const ageMinutes = (Date.now() - fetchedAt) / 60000;
  if (ageMinutes > 20 || ageMinutes < -5) throw new Error('Market feed is stale or clock is inconsistent: age ' + ageMinutes.toFixed(1) + ' minutes.');

  const ranked = [];
  for (const raw of lines.slice(1)) {
    const c = csvLine(raw);
    if (normalize(c[ix['نوع']]) !== 'سهم') continue;
    const symbol = normalize(c[ix['نماد']]);
    const last = field(c, ix, 'آخرین معامله') || field(c, ix, 'قیمت پایانی');
    const close = field(c, ix, 'قیمت پایانی');
    const volume = field(c, ix, 'حجم معاملات');
    const value = field(c, ix, 'ارزش معاملات');
    const retailNet = field(c, ix, 'ورود پول حقیقی');
    const legalNet = field(c, ix, 'ارزش خرید حقوقی') - field(c, ix, 'ارزش فروش حقوقی');
    const power = field(c, ix, 'قدرت خریدار حقیقی');
    const avgMonth = field(c, ix, 'میانگین حجم ماه');
    const volumeRatio = avgMonth > 0 ? volume / avgMonth : 0;
    const changePct = field(c, ix, 'درصد تغییر پایانی');
    const buyQueue = normalize(c[ix['صف']]) === 'صف خرید';
    const sellQueue = normalize(c[ix['صف']]) === 'صف فروش';
    const lastTrade = c[ix['زمان آخرین معامله']] || '';
    const tradeDate = String(c[ix['زمان آخرین معامله']] || '').slice(0, 10);
    const feedDate = String(meta.fetched_at_tehran || tehranNow()).slice(0, 10);
    if (!symbol || last <= 0 || volume <= 0 || value <= 0 || tradeDate !== feedDate) continue;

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
      power: Number(power.toFixed(2)), changePct: Number(changePct.toFixed(2)),
      volumeRatio: Number(volumeRatio.toFixed(2)), score, lastTrade,
      buyQueue, sellQueue, sourceType: 'share'
    });
  }
  if (ranked.length < 100) throw new Error('Only ' + ranked.length + ' usable share rows found; refusing to publish incomplete scan.');
  ranked.sort((a, b) => b.score - a.score || b.retailNet - a.retailNet || b.value - a.value);
  const candidates = ranked.filter(x => x.score >= 5 && !x.sellQueue && !x.buyQueue && x.power > 0 && x.power <= 10).slice(0, 20);
  const report = {
    status: 'ok',
    generatedAt: meta.fetched_at_utc,
    tehranTime: meta.fetched_at_tehran || tehranNow(),
    source: 'TSETMC · public live mirror (CSV + investor-flow fields)',
    sourceUrl: 'https://github.com/alitamizi/tse-data',
    sourceAgeMinutes: Number(Math.max(0, ageMinutes).toFixed(1)),
    flowUnit: 'rial',
    flowMethod: 'source-provided net real investor cash flow; legal net = legal buy value − legal sell value',
    marketRows: lines.length - 1, clientRows: ranked.length, matchedRows: ranked.length, scoringMax: 8,
    retailNetPositive: ranked.filter(x => x.retailNet > 0).length,
    legalNetPositive: ranked.filter(x => x.legalNet > 0).length,
    candidates
  };
  fs.mkdirSync('docs/data', { recursive: true });
  fs.writeFileSync('docs/data/daily-scan.json', JSON.stringify(report, null, 2) + '\n');
  console.log('Published fresh TSETMC mirror scan:', ranked.length, 'shares; ', candidates.length, 'shortlisted; feed age', report.sourceAgeMinutes, 'minutes.');
}
main().catch(error => {
  console.error('Market scan failed:', error);
  const failure = {
    status: 'error', generatedAt: new Date().toISOString(), tehranTime: tehranNow(),
    source: 'TSETMC public live mirror', error: String(error?.message || error),
    marketRows: 0, clientRows: 0, matchedRows: 0,
    retailNetPositive: 0, legalNetPositive: 0, candidates: []
  };
  fs.mkdirSync('docs/data', { recursive: true });
  fs.writeFileSync('docs/data/daily-scan.json', JSON.stringify(failure, null, 2) + '\n');
  process.exitCode = 1;
});
