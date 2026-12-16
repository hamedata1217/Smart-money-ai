const fs = require('fs');

const API = 'https://cdn.tsetmc.com/api';
const MARKET_QUERY = '?market=0&industrialGroup=&paperTypes%5B0%5D=1&paperTypes%5B1%5D=2&paperTypes%5B2%5D=3&paperTypes%5B3%5D=4&paperTypes%5B4%5D=5&paperTypes%5B5%5D=6&paperTypes%5B6%5D=7&paperTypes%5B7%5D=8&paperTypes%5B8%5D=9&showTraded=true&withBestLimits=false&hEven=0&RefID=0';
const headers = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Referer': 'https://www.tsetmc.com/',
  'Origin': 'https://www.tsetmc.com'
};

async function get(path) {
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(API + path, { headers, signal: controller.signal });
      if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + path);
      const data = await response.json();
      if (!data || typeof data !== 'object') throw new Error('Invalid JSON response for ' + path);
      return data;
    } catch (error) {
      lastError = error;
      console.error('TSETMC attempt ' + attempt + '/4 failed:', error.cause?.code || error.message);
    } finally {
      clearTimeout(timer);
    }
    if (attempt < 4) await new Promise(resolve => setTimeout(resolve, attempt * 2000));
  }
  throw new Error('TSETMC connection failed after 4 attempts: ' + String(lastError?.cause?.code || lastError?.message || lastError));
}

const list = (obj, key) => Array.isArray(obj?.[key]) ? obj[key] : [];
const idOf = row => String(row?.insCode ?? row?.inscode ?? row?.ins_code ?? '');
const number = (obj, ...keys) => {
  for (const key of keys) {
    if (obj?.[key] !== undefined && obj[key] !== null && obj[key] !== '') {
      const value = Number(obj[key]);
      if (Number.isFinite(value)) return value;
    }
  }
  return 0;
};
const tehranTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}).format(new Date());

async function main() {
  const [marketResponse, clientResponse] = await Promise.all([
    get('/ClosingPrice/GetMarketWatch' + MARKET_QUERY),
    get('/ClientType/GetClientTypeAll')
  ]);
  const marketRows = list(marketResponse, 'marketwatch');
  const clientRows = list(clientResponse, 'clientTypeAllDto');
  if (!marketRows.length) throw new Error('TSETMC marketwatch returned no symbols');
  if (!clientRows.length) throw new Error('TSETMC client type endpoint returned no rows');

  const clientById = new Map(clientRows.map(row => [idOf(row), row]).filter(entry => entry[0]));
  const ranked = [];

  for (const quote of marketRows) {
    const id = idOf(quote);
    const flow = clientById.get(id);
    if (!id || !flow) continue;

    const symbol = String(quote.lVal18AFC || quote.l18 || quote.symbol || '').trim();
    const last = number(quote, 'pDrCotVal', 'pl', 'last');
    const volume = number(quote, 'qTotTran5J', 'tvol', 'volume');
    const value = number(quote, 'qTotCap', 'tval', 'value');
    const yesterday = number(quote, 'priceYesterday', 'py');
    const baseVolume = number(quote, 'baseVol', 'baseVolume');

    const retailBuyVolume = number(flow, 'buy_I_Volume', 'buyIVolume');
    const retailSellVolume = number(flow, 'sell_I_Volume', 'sellIVolume');
    const legalBuyVolume = number(flow, 'buy_N_Volume', 'buyNVolume');
    const legalSellVolume = number(flow, 'sell_N_Volume', 'sellNVolume');
    const retailBuyCount = number(flow, 'buy_CountI', 'buyCountI', 'buy_I_Count');
    const retailSellCount = number(flow, 'sell_CountI', 'sellCountI', 'sell_I_Count');

    if (!symbol || last <= 0 || volume <= 0) continue;
    if (!(retailBuyVolume || retailSellVolume || legalBuyVolume || legalSellVolume)) continue;

    // TSETMC ClientTypeAll provides investor volumes, not reliable cash-value fields.
    // Approximate net cash flow with last traded price and label it as estimated.
    const retailNet = (retailBuyVolume - retailSellVolume) * last;
    const legalNet = (legalBuyVolume - legalSellVolume) * last;
    const avgRetailBuy = retailBuyCount > 0 ? retailBuyVolume / retailBuyCount : 0;
    const avgRetailSell = retailSellCount > 0 ? retailSellVolume / retailSellCount : 0;
    const power = avgRetailSell > 0 ? avgRetailBuy / avgRetailSell : 0;
    const changePct = yesterday > 0 ? (last / yesterday - 1) * 100 : 0;
    const volumeRatio = baseVolume > 0 ? volume / baseVolume : 0;

    let score = 0;
    if (retailNet > 0) score += 2;
    if (legalNet > 0) score += 1;
    if (power >= 1.5) score += 2;
    else if (power >= 1.15) score += 1;
    if (volumeRatio >= 1.5) score += 2;
    else if (volumeRatio >= 1) score += 1;
    if (changePct > 0 && changePct < 4.5) score += 1;
    if (value >= 50000000000) score += 1;

    ranked.push({
      symbol, last, volume, value, retailNet, legalNet, power: Number(power.toFixed(2)),
      changePct: Number(changePct.toFixed(2)), volumeRatio: Number(volumeRatio.toFixed(2)),
      score, flowUnit: 'rial', flowMethod: 'estimated net investor volume × last price'
    });
  }

  if (!ranked.length) throw new Error('No symbols matched between marketwatch and client type data');
  ranked.sort((a, b) => b.score - a.score || b.retailNet - a.retailNet);

  const candidates = ranked.filter(row => row.score >= 5).slice(0, 20);
  const report = {
    status: 'ok',
    generatedAt: new Date().toISOString(),
    tehranTime,
    source: 'TSETMC public API',
    flowUnit: 'rial',
    flowMethod: 'estimated net investor volume × last price',
    marketRows: marketRows.length,
    clientRows: clientRows.length,
    matchedRows: ranked.length,
    retailNetPositive: ranked.filter(row => row.retailNet > 0).length,
    legalNetPositive: ranked.filter(row => row.legalNet > 0).length,
    candidates
  };
  fs.mkdirSync('docs/data', { recursive: true });
  fs.writeFileSync('docs/data/daily-scan.json', JSON.stringify(report, null, 2) + '\n');
  console.log('Published report:', ranked.length, 'matched symbols;', candidates.length, 'shortlisted.');
}

main().catch(error => {
  console.error('Daily market scan failed:', error);
  const failure = {
    status: 'error',
    generatedAt: new Date().toISOString(),
    tehranTime,
    source: 'TSETMC public API',
    error: String(error?.message || error),
    marketRows: 0,
    clientRows: 0,
    matchedRows: 0,
    retailNetPositive: 0,
    legalNetPositive: 0,
    candidates: []
  };
  fs.mkdirSync('docs/data', { recursive: true });
  fs.writeFileSync('docs/data/daily-scan.json', JSON.stringify(failure, null, 2) + '\n');
  console.log('Unavailable-data report written; no old prices or candidates retained.');
});
