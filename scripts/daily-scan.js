const fs = require('fs');

const base = 'https://cdn.tsetmc.com/api';
const qs = '?market=0&industrialGroup=&paperTypes%5B0%5D=1&paperTypes%5B1%5D=2&paperTypes%5B2%5D=3&paperTypes%5B3%5D=4&paperTypes%5B4%5D=5&paperTypes%5B5%5D=6&paperTypes%5B6%5D=7&paperTypes%5B7%5D=8&paperTypes%5B8%5D=9&showTraded=true&withBestLimits=false&hEven=0&RefID=0';
const headers = {'User-Agent':'Mozilla/5.0 (compatible; SmartMoneyAI/1.0)','Accept':'application/json','Referer':'https://www.tsetmc.com/'};
async function get(path) {
  let lastError;
  for (let attempt=1; attempt<=3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), 25000);
    try {
      const r = await fetch(base + path, {headers,signal:controller.signal});
      if (!r.ok) throw new Error('TSETMC HTTP ' + r.status + ' for ' + path);
      return await r.json();
    } catch(e) { lastError=e; console.error('TSETMC request attempt',attempt,'failed:',e.message); }
    finally { clearTimeout(timer); }
    await new Promise(resolve=>setTimeout(resolve,1500*attempt));
  }
  throw new Error('TSETMC unreachable after 3 attempts: '+String(lastError?.cause?.code||lastError?.message||lastError));
}
const arr=(o,k)=>Array.isArray(o?.[k])?o[k]:(o?.[k]&&typeof o[k]==='object'?[o[k]]:[]);
const key=o=>String(o.insCode??o.inscode??o.ins_code??'');
const val=(o,...ks)=>{for(const k of ks) if(o?.[k]!=null && o[k]!==''){const n=Number(o[k]);if(Number.isFinite(n))return n;}return 0;};
const tehran=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());
(async()=>{
 const [mw,ct]=await Promise.all([get('/ClosingPrice/GetMarketWatch'+qs),get('/ClientType/GetClientTypeAll')]);
 const rows=arr(mw,'marketwatch'), flows=arr(ct,'clientTypeAllDto');
 if(!rows.length||!flows.length) throw new Error('Missing marketwatch or client type data');
 const fmap=new Map(flows.map(x=>[key(x),x]));
 const ranked=rows.map(x=>{
  const f=fmap.get(key(x)); if(!f)return null;
  const symbol=x.lVal18AFC||x.l18||x.symbol||x.instrumentName||'';
  const last=val(x,'pDrCotVal','pl','last'), close=val(x,'pClosing','pc','close');
  const volume=val(x,'qTotTran5J','tvol','volume'), value=val(x,'qTotCap','tval','value');
  const retailBuy=val(f,'buy_I_Value','buyIValue'), retailSell=val(f,'sell_I_Value','sellIValue');
  const legalBuy=val(f,'buy_N_Value','buyNValue'), legalSell=val(f,'sell_N_Value','sellNValue');
  const buyers=val(f,'buy_CountI','buyCountI'), sellers=val(f,'sell_CountI','sellCountI');
  const retailNet=retailBuy-retailSell, legalNet=legalBuy-legalSell;
  const power=(buyers>0&&sellers>0&&retailSell>0)?(retailBuy/buyers)/(retailSell/sellers):0;
  const yesterday=val(x,'priceYesterday','py');
  const changePct=yesterday>0?(last/yesterday-1)*100:0;
  let score=0;
  if(legalNet>0)score+=3;if(retailNet>0)score+=2;
  if(power>=1.5)score+=2;else if(power>=1.15)score+=1;
  if(volume>0&&value>0)score+=1;if(changePct>0&&changePct<4.5)score+=1;
  return {symbol,last,volume,value,legalNet,retailNet,power:Number(power.toFixed(2)),changePct:Number(changePct.toFixed(2)),score};
 }).filter(x=>x&&x.symbol&&x.last>0&&x.volume>0);
 if(!ranked.length) throw new Error('No matched symbols with valid quote and client-type data');
 ranked.sort((a,b)=>b.score-a.score||b.legalNet-a.legalNet);
 const candidates=ranked.filter(x=>x.score>=5).slice(0,20);
 const report={generatedAt:new Date().toISOString(),tehranTime:tehran,source:'TSETMC public API',status:'ok',marketRows:rows.length,matchedRows:ranked.length,legalNetPositive:ranked.filter(x=>x.legalNet>0).length,retailNetPositive:ranked.filter(x=>x.retailNet>0).length,candidates};
 fs.mkdirSync('docs/data',{recursive:true});
 fs.writeFileSync('docs/data/daily-scan.json',JSON.stringify(report,null,2)+'\n');
 console.log('Saved daily scan:',report.matchedRows,'matched,',candidates.length,'candidates at',tehran);
})().catch(e=>{
  console.error('Daily market scan failed:',e);
  fs.mkdirSync('docs/data',{recursive:true});
  const failure={status:'error',generatedAt:new Date().toISOString(),tehranTime:tehran,source:'TSETMC public API',error:String(e?.message||e),marketRows:0,matchedRows:0,legalNetPositive:0,retailNetPositive:0,candidates:[]};
  fs.writeFileSync('docs/data/daily-scan.json',JSON.stringify(failure,null,2)+'\n');
  // Publish an explicit unavailable-data status instead of leaving an old report.
  console.log('Published unavailable-data status for',tehran);
});
