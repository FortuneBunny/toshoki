import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { placeableTiles } from '../../src/core/district.js';
// s8 の手で組む筋書き: 琥珀京へ食べ物と甘味と贅沢品を集め、需要施設を建て、高値の品で稼ぐ
import * as G from '../../src/core/index.js';
import { coastalFreightPolicy, freightTypes } from './s8-freight.mjs';
import { advanceBot, fireStops, rushResults, sellCargo, trackRush } from './rush.mjs';
import { s8Types } from './s8-types.mjs';

export { freightTypes, s8Types };

const { GOODS } = G;
const NO_STOPS = new Set();
export function play(g, seed, cutoff=900, { trial, freight, trace, fire, verbose } = {}) {
  const fam=g.family;
  const FSTART=g.fieldDay;
  const opt=new Set(['civics','fields','cap','post2','mill','refinery',...(g.donate?['donate']:[])]);
  const w = G.createWorld('s8', { seed, trial });
  if (fire || verbose) trackRush(w, fire);
  G.chooseFamily(w, fam);
  const site = G.foundSites(w, 1)[0];
  G.foundPost(w, site.x, site.y);
  const post = Object.values(w.cities).find((c) => c.founded).id;
  const P = w.player;
  const coastal = freight && coastalFreightPolicy(w, freight, g.reserve, resumeFreight);
  const log=()=>{}; const achieved=[null,null,null]; let lastRevenue=0; const revenues={}; let minSilver=P.silver; let debtDays=0; let beforeTickUnmet=[0,1,2];
  const stop = (city, buy = [], sell = []) => ({ city, buy: buy.map(([good, qty, mx]) => ({ good, qty, max: mx ?? GOODS[good].base * 1.6 })), sell: sell.map((good) => ({ good, min: 0 })) });
  function order(m, stops, guards = 0, keepAlt=false) { const r = G.setOrder(w, m.id, { stops: fireStops(w, stops), keepAlt, guards:0, reserve:g.reserve }); if (!r.ok) log('order fail', m.name, r.error); if(r.ok) { const o=m.order; let p=o.profit; const key=m.job?.label||m.name; revenues[key]=(revenues[key]||0)+(w.stats.revenue-lastRevenue); lastRevenue=w.stats.revenue; Object.defineProperty(o,'profit',{get:()=>p,set:v=>{revenues[key]=(revenues[key]||0)+(w.stats.revenue-lastRevenue); lastRevenue=w.stats.revenue;p=v},enumerable:true,configurable:true}); } return r.ok; }
  const fairRecords=new Map();
  const observeFairs=()=>{for(const x of G.knownShifts(w))if(w.day>=x.start)fairRecords.set(x.id,{id:x.id,good:x.good,start:x.start,end:G.fairEnd(x),sold:x.sold||0,others:x.others||0,want:x.want});};
  const decisions = [];
  const publicEvents = [];
  function step() {
    observeFairs();
    beforeTickUnmet = G.goalsStatus(w).flatMap((goal, i) => goal.done ? [] : [i]);
    const { events } = advanceBot(w, { stopOn: NO_STOPS });
    coastal?.observe(events);
    const observed = ['shift', 'shiftEnd', 'orderAlt', 'rival', 'orderNote', 'gang', 'gangHeld'];
    for (const event of events) {
      if (observed.includes(event.type)) publicEvents.push({ day: w.day, type: event.type, text: event.text });
    }
    observeFairs();
    minSilver = Math.min(minSilver, P.silver);
    G.goalsStatus(w).forEach((goal, i) => {
      if (goal.p >= 1 && achieved[i] === null) achieved[i] = w.day;
    });
  }
  const dairy = () => { const k = w.cities.kohaku; return `kohaku ${Math.round(k.pop)} glu${Math.round(k.glucose)} r=${(G.growthPerDay(k)*100).toFixed(2)}% lux${k.luxury.toFixed(2)} diet ${Object.entries(k.diet).filter(([,v])=>v>0.02).map(([g,v])=>g+':'+v.toFixed(2)).join(',')} | post ${Math.round(w.cities[post].pop)} p2 ${post2?Math.round(w.cities[post2].pop)+'g'+w.cities[post2].grade:'-'} g${w.cities[post].grade} glu${Math.round(w.cities[post].glucose)} | silver ${Math.round(P.silver)} nw ${Math.round(G.netWorth(w))} | goals ${G.goalsStatus(w).map(g=>Math.round(g.p*100)).join('/')}`; };

  const [h, l] = P.merchants;
  const postFoods = fam === 'budou' ? ['grapes', 'raisins', 'honey'] : ['millet'];
  // 1. ハサン: 交易所の品 → 琥珀京、琥珀京の麦・キビ → 交易所
  if (fam === 'budou') order(h, [stop(post, [['grapes', 12], ['raisins', 4], ['honey', 4]], ['wheat', 'millet', 'rice']), stop('kohaku', [['wheat', 10], ['millet', 6]], ['grapes', 'raisins', 'honey'])]);
  else { const st = stop(post, [['millet', 6]], ['wheat', 'rice']); st.load = ['whitesugar', 'molasses*6']; order(h, [st, stop('kohaku', [['wheat', 12]], ['millet', 'whitesugar', 'molasses'])]); }
  // 2. ライラ: 米どころの米 → 琥珀京、琥珀京の陶器 → 米どころ
  order(l, [stop('kome', [['rice', 18]], ['pottery']), stop('kohaku', [['pottery', 2]], ['rice'])]);
  let hired = 0;
  const sugarJob = { t: 'donkey', stops: () => { const st = stop(post2, [['millet', 6]], ['wheat', 'rice', 'grapes']); st.load = ['whitesugar', 'molasses*6']; return [st, stop('kohaku', [['wheat', 12]], ['millet', 'whitesugar', 'molasses'])]; }, ready: () => post2 && P.buildings.length };
  const feedJob = { t: 'donkey', stops: () => [stop('kohaku', [['wheat', 12], ['millet', 6]], ['grapes', 'raisins', 'honey']), stop(post2, [['grapes', 12], ['raisins', 3], ['honey', 3]], ['wheat', 'millet', 'rice'])], ready: () => post2 };
  let want = [
    // [名前, 輸送手段, 買う町, stops]
    { t: 'camel', at: 'natsume', stops: () => [stop('hari', [['silk', 20, 120], ['spice', 12, 100]], ['pottery','dates']), stop('kohaku', [['pottery', 4]], ['silk', 'spice'])], guards: 2 },
    { t: 'donkey', stops: () => [stop('seikai', [['tea', 14, 50], ['rice', 6]], ['pottery']), stop('kohaku', [['pottery', 4]], ['tea', 'rice'])] },
    { t: 'camel', at: 'natsume', stops: () => [stop('natsume', [['dates', 30]], ['salt', 'pottery']), stop('kohaku', [['pottery', 3]], ['dates'])] },
    { t: 'donkey', stops: () => [stop('minami', [['rawsugar', 10, 40], ['spice', 8, 100]], ['pottery']), stop('kome', [['rice',6]], []), stop('kohaku', [], ['rawsugar', 'spice', 'rice'])] },
  ];

  want.forEach((x,i)=>x.label=['silk','tea','dates','south'][i]);
  const sugarRoute=()=>{const c=fam==='kibi'?post:post2;const st=stop(c,[],['wheat','rice']);st.load=['whitesugar',`molasses*${g.molasses}`,...(g.kind==='sweets'?['sweets']:[])];if(g.wait) st.waitFor={good:'whitesugar',qty:g.wait};return [st,stop('kohaku',[['wheat',g.wheat]],['whitesugar','molasses','sweets'])];};
  const sugar={t:g.sugarTransport,label:'sugar',ready:()=>!!(fam==='kibi'?post:post2)&&P.buildings.some(b=>b.type==='mill'),stops:sugarRoute};
  if(g.kind==='sugar') want=[sugar,want[0],want[1],want[2]];
  if(g.kind==='sweets') want=[sugar,want[1],want[2],{...sugar,label:'sugar2'}];
  if(g.kind==='silk') want=[want[0],sugar,want[1],want[2]];
  if(g.kind==='minimum') want=[want[0],sugar,want[1],want[2]];
  if(g.kind==='warehouse') want=[want[0],sugar,want[1],want[2]];
  if(g.kind==='minimum') { const orig=want[0].stops;want[0].stops=()=>{const st=orig();st[1].sell=st[1].sell.map(x=>({...x,min:x.good==='silk'?g.min:0}));return st;}; }
  if(g.kind==='warehouse') {const orig=want[0].stops;want[0].stops=()=>{const st=orig();st[1].sell=[];st[1].unload=['silk','spice'];return st;};}
  if(g.detour) for(const job of want){const orig=job.stops;job.stops=()=>{const st=orig(); if(st.some(s=>s.sell.some(v=>['silk','whitesugar'].includes(v.good)))) st.splice(1,0,...g.detour.map(c=>stop(c,[],['silk','whitesugar']))); return st;};}
  // Scale the fixed purchase quantities, without using price/event observations.
  for(const job of want){const orig=job.stops;job.stops=()=>orig().map(s=>({...s,buy:s.buy.map(b=>({...b,qty:Math.max(1,Math.round(b.qty*g.scale))}))}));}
  let secondSite;
  let post2 = null;

  const placeable = (c, type) => placeableTiles(c, G.cityTier(c), type);
  function safeStops(m,stops){
   const gangs=G.knownGangs(w).filter(x=>g.mode!=='react'||w.day>=x.start);
   if(!gangs.length)return stops;
   const bad=(a,b)=>{const r=G.findPath(w,a,b,m.transport);if(!r)return true;return gangs.some(x=>w.day+r.days>=x.start&&w.day<x.end&&r.tiles.some(([xx,yy])=>G.inGangZone(G.gangZone(w,x),xx,yy)));};
   const result=[];
   for(let i=0;i<stops.length;i++){
    const a=stops[i].city,b=stops[(i+1)%stops.length].city;result.push(stops[i]);if(!bad(a,b))continue;
    const vias=['natsume','shio','kohaku'].filter(c=>c!==a&&c!==b&&!bad(a,c)&&!bad(c,b)).sort((x,y)=>(G.findPath(w,a,x,m.transport).days+G.findPath(w,x,b,m.transport).days)-(G.findPath(w,a,y,m.transport).days+G.findPath(w,y,b,m.transport).days));
    if(vias.length)result.push(stop(vias[0]));
   }
   return result;
  }
  const spare = () => Math.max(3000, g.reserve + 2000, 30 * G.dailyCost(w));
  let canal;
  const craftTechs = { sugarart: 'sugarcraft', spicesugar: 'spicesugar', teacake: 'teaceremony' };
  let confectionery;
  let seaRouteVersion;
  let craftedRoute;
  let craftEnabled = false;
  let lastRecipeDay = 0;

  function portRoute(type, recipe) {
    const cargo = type === 'carrack' ? (g.q10 ? [60, 50, 54, 50] : [48, 40, 38, 38]) : [26, 16, 22, 23];
    const fairSugar = G.knownShifts(w).some(x => x.good === 'whitesugar' && w.day < G.fairEnd(x));
    const sugar = recipe && !fairSugar && recipe.in.whitesugar ? [['whitesugar', 9, 55]] : [];
    const honey = recipe?.in.honey ? [['honey', 8, g.q10 ? 42 : 24]] : [];
    const input = recipe ? Object.keys(recipe.in) : [];
    const sweets = Object.keys(craftTechs);
    const stops = [
      stop('minami', [...sugar, ['spice', cargo[0], 70], ['rawsugar', cargo[1], 40]], ['pottery']),
      stop('seikai', [['tea', cargo[2], 44], ['rice', cargo[3], 40]], ['teacake']),
      stop('kohaku', [...honey, ['pottery', 4]], ['spice', 'rawsugar', 'tea', 'rice', ...sweets]),
    ];
    if (recipe) {
      stops[2].unload = input;
      stops[2].load = sweets.map(good => good + '*8');
      for (const line of stops[2].sell) if (sweets.includes(line.good)) line.min = 1;
      if (recipe.in.whitesugar && fairSugar && G.unitBuy(w, w.cities.kohaku, 'whitesugar') < 30) {
        stops[2].buy.unshift({ good: 'whitesugar', qty: 9, max: 30 });
      }
    }
    return stops;
  }

  function resumeFreight(m, bought) {
    if (bought && m.job?.label === 'tea') {
      // 陸便から替えたときも、元の茶の便と同じ3港を回る。
      if (canal === undefined) canal = G.planPath(w, 'minami', 'kohaku', 'canal');
      if (canal && !G.findPath(w, 'minami', 'kohaku', m.transport)) {
        G.buildPath(w, 'minami', 'kohaku', 'canal');
      }
      if (order(m, portRoute(m.transport, craftedRoute), 0, true)) {
        seaRouteVersion = craftedRoute?.name;
        return;
      }
    }
    if (m.order) G.resumeOrder(w, m.id);
  }

  function standardShips() {
    if (w.day < 120) return;
    const m = P.merchants.find(m => m.job?.label === 'tea' && m.order && !m.order.altOn && !coastal?.controls(m));
    if (!m || m.transport === 'carrack') return;
    if (canal === undefined) canal = G.planPath(w, 'minami', 'kohaku', 'canal');
    if (!canal) return;
    const ship = m.transport === 'dhow';
    const tech = G.TECHS.carrack.cost;
    const upgrade = ship && w.day >= 150;
    if (ship && !upgrade) return;
    const type = upgrade ? 'carrack' : 'dhow';
    const cost = G.TRANSPORTS[type].cost - G.TRANSPORTS[m.transport].cost / 2;
    const research = upgrade && !w.techs?.carrack ? tech : 0;
    if (P.silver < spare() + cost + research + (m.transport === 'dhow' ? 0 : canal.cost)) {
      if (m.order.pauseNext === 'kohaku' || (!m.travel && m.order.paused && m.city === 'kohaku')) G.resumeOrder(w, m.id);
      return;
    }
    if (!m.travel && m.city === 'kohaku') {
      if (!ship && !G.buildPath(w, 'minami', 'kohaku', 'canal').ok) return;
      if (research && !G.buyTech(w, 'carrack').ok) return;
      if (!G.buyTransport(w, m.id, type).ok) return;
      const cargo = type === 'carrack' ? [40, 22, 25, 25] : [28, 16, 18, 18];
      const stops = [
        stop('minami', [['spice', cargo[0], 100], ['rawsugar', cargo[1], 40]], ['pottery']),
        stop('seikai', [['tea', cargo[2], 50], ['rice', cargo[3], 40]], []),
        stop('kohaku', [['pottery', 4]], ['spice', 'rawsugar', 'tea', 'rice']),
      ];
      if (!order(m, stops)) throw Error('Failed to configure sea route');
      trace?.push(['ship', w.day, type]);
    } else {
      G.pauseOrderAtNext(w, m.id, 'kohaku');
    }
  }

  function portShips() {
    if (w.day < 120) return;
    const m = P.merchants.find(m => m.job?.label === 'tea' && m.order && !m.order.altOn && !coastal?.controls(m));
    if (!m) return;
    if (canal === undefined) canal = G.planPath(w, 'minami', 'kohaku', 'canal');
    if (!canal) return;
    if (m.transport !== 'carrack') {
      const dhow = m.transport === 'dhow';
      const type = dhow ? 'carrack' : 'dhow';
      const port = 'seikai';
      const tech = G.techList(w).find(t => t.id === 'carrack');
      const research = dhow && !w.techs?.carrack ? tech.price : 0;
      const cost = (g.q10 ? G.transportDef(w,type) : G.TRANSPORTS[type]).cost - G.TRANSPORTS[m.transport].cost / 2;
      const shops = portRoute('carrack', craftedRoute).slice(0, 2);
      const restockDays = G.findPath(w, 'seikai', 'minami', 'dhow')?.days || 0;
      const expected = shops.reduce((sum, st) => sum + st.buy.reduce((n, b) => {
        const c = w.cities[st.city];
        return n + Math.min(b.qty, Math.floor((c.stock[b.good] || 0) + (m.cargo[b.good] || 0) + (c.produces[b.good] || 0) * restockDays)) * GOODS[b.good].weight;
      }, 0), 0);
      const ready = (!dhow || (!g.noShip && tech.available && G.cityTier(w.cities.seikai) >= 2 && expected > G.cargoCap(m))) &&
        P.silver >= spare() + cost + research + (dhow ? 0 : canal.cost) + 350;
      if (ready) {
        if (!m.travel && m.city === port) {
          if (!dhow && !G.buildPath(w, 'minami', 'kohaku', 'canal').ok) return;
          if (research && !G.buyTech(w, 'carrack').ok) return;
          if (!G.buyTransport(w, m.id, type).ok) return;
          if (!order(m, portRoute(type, craftedRoute), 0, true)) throw Error('港の便を組めない');
          seaRouteVersion = craftedRoute?.name;
          trace?.push(['ship', w.day, type, port, expected]);
          return;
        }
        G.pauseOrderAtNext(w, m.id, port);
      } else if (m.order.pauseNext === port || (!m.travel && m.order.paused && m.city === port)) {
        G.resumeOrder(w, m.id);
      }
    }
    if (m.transport !== 'dhow' && m.transport !== 'carrack') return;
    if (seaRouteVersion !== craftedRoute?.name && !m.order.paused && !m.order.pauseNext) {
      if (order(m, portRoute(m.transport, craftedRoute), 0, true)) seaRouteVersion = craftedRoute?.name;
    }
  }


  function usefulSweets() {
    const carrier = P.merchants.find(m => m.job?.label === 'tea' && ['dhow','carrack'].includes(m.transport));
    if (!carrier || w.day < 150) return;
    const k = w.cities.kohaku;
    const wh = P.warehouses.kohaku;
    const stock = wh?.stock ?? {};
    const b = confectionery;
    if (b) {
      for (const m of P.merchants) {
        if (!m.order || m.order.altOn || m === carrier) continue;
        for (const st of G.baseStops(m.order)) {
          if (st.city !== k.id) continue;
          const materials = st.sell.filter(x => ['honey','whitesugar'].includes(x.good)).map(x=>x.good);
          if (!materials.length) continue;
          const keep = materials.filter(good => (stock[good] || 0) < (good==='honey' ? 8 : 14));
          st.unload = [...(st.unload || []).filter(good=>!materials.includes(good)),...keep];
        }
      }
      if ((stock.sugarart || 0) + (stock.spicesugar || 0) >= 12 || P.silver < g.reserve + 100) {
        G.setBuilding(w,b.id,{active:false});
        return;
      }
    }
    if (w.day % 7 !== 0) {
      if (b && craftedRoute) G.setBuilding(w,b.id,{active:true});
      return;
    }
    const source = { whitesugar: [k, w.cities[fam==='kibi' ? post : post2]], spice:[k,w.cities.minami], honey:[k,w.cities[fam==='budou' ? post : post2]] };
    const techs = G.techList(w);
    const recipes = G.recipeList(w,'confectionery').flatMap(recipe => {
      const [good, qty] = Object.entries(recipe.out)[0];
      const tech = techs.find(t=>t.id===craftTechs[good]);
      if (!['sugarart','spicesugar'].includes(good) || !tech?.available || (recipe.minTier || 0)>G.cityTier(k)) return [];
      let cost=0,ready=true;
      for (const [ingredient,n] of Object.entries(recipe.in)) {
        const prices=source[ingredient].filter(c=>c && (c.stock[ingredient]||0)>=n).map(c=>G.quote(w,c,ingredient,n));
        if ((stock[ingredient] || 0) >= n) prices.push((wh.basis[ingredient] || GOODS[ingredient].base) * n);
        if (!prices.length && ingredient==='whitesugar') {
          const millTown=source.whitesugar[1]?.id;
          if (millTown && P.buildings.some(b=>b.city===millTown && b.type==='mill')) prices.push(G.quote(w,k,ingredient,n));
        }
        if (!prices.length) return [];
        cost+=Math.min(...prices);
        ready&&=(stock[ingredient] || 0)+(k.stock[ingredient] || 0)>=n;
      }
      const margin=G.quote(w,k,good,-qty*3)/3-cost-G.BUILDINGS.confectionery.upkeep/2;
      const fee=recipe.lock ? tech.price : 0;
      const score=(margin * Math.max(0, 530-w.day) / 5 - fee) / recipe.in.whitesugar;
      return margin>0 && score>0 ? [{recipe,tech,fee,score,ready}] : [];
    }).sort((a,b)=>Number(b.ready)-Number(a.ready)||b.score-a.score);
    const best=recipes[0];
    if (!best || P.silver < g.reserve + best.fee + (b ? 0 : G.BUILDINGS.confectionery.cost) + 800) return;
    if (best.fee && !G.buyTech(w,best.tech.id).ok) return;
    if (!b) {
      const built=G.build(w,k.id,'confectionery');
      if (!built.ok) return;
      confectionery=P.buildings.find(q=>q.id===built.building);
      trace?.push(['workshop',w.day,k.id]);
    }
    if (craftedRoute?.name!==best.recipe.name)
      trace?.push(['recipe',w.day,best.recipe.name]);
    craftedRoute=best.recipe;
    G.setBuilding(w,confectionery.id,{recipe:craftedRoute.name,autoBuy:true,priceCap:2.8,active:true});
  }

  function sweets() {
    if (g.q10 === 'craft') return usefulSweets();
    if (w.day < 150 || g.q10 === 'canal') return;
    const m = P.merchants.find(m => m.job?.label === 'tea' && ['dhow', 'carrack'].includes(m.transport));
    if (!m) return;
    const k = w.cities.kohaku;
    const b = confectionery ?? P.buildings.find(x => x.type === 'confectionery' && x.city === 'kohaku');
    const wh = P.warehouses.kohaku?.stock ?? {};
    if (b) {
      if(g.q10==='craft' && craftedRoute?.in.honey && !(wh.honey>=1) && !(k.stock.honey>=1)
        && !k.district.buildings.some(b=>b.type==='apiary') && P.silver > spare()+200) {
        const tile=placeable(k,'apiary')[0];
        if(tile) G.placeProducer(w,k.id,'apiary',...tile);
      }
      const pending = Object.keys(craftTechs).reduce((n, good) => n + (wh[good] || 0), 0);
      if (pending >= 8 || P.silver < g.reserve + 100) {
        G.setBuilding(w, b.id, { active: false });
        return;
      }
    }
    if (w.day % 7 !== 0 && (!b || !craftedRoute)) return;
    if ((w.day % 7 === 0 && w.day - lastRecipeDay >= 14) || !craftedRoute) {
      const byTech = G.techList(w);
      const fairSugar = G.knownShifts(w).some(x => x.good === 'whitesugar' && w.day < G.fairEnd(x));
      const remaining = Math.max(0, (g.q10 === 'craft' ? 550 : 443) - w.day);
      const options = G.recipeList(w, 'confectionery').flatMap(recipe => {
        const [good, made] = Object.entries(recipe.out)[0];
        const tech = byTech.find(t => t.id === craftTechs[good]);
        if (g.q10 === 'craft' && !['sugarart','spicesugar'].includes(good)) return [];
        if (!tech?.available || (recipe.minTier || 0) > G.cityTier(k)) return [];
        if (recipe.in.whitesugar && fairSugar && !g.q10 && G.unitBuy(w, k, 'whitesugar') > 30) return [];
        const batches = 4;
        const value = G.quote(w, k, good, -made * batches);
        const materials = Object.entries(recipe.in).reduce((sum, [id, n]) => {
          const sources = id === 'tea' ? ['seikai'] : id === 'spice' ? ['minami'] : id === 'whitesugar' ? ['minami', 'kohaku'] : ['kohaku'];
          const prices = sources.filter(city => w.cities[city].stock[id] >= n).map(city => G.unitBuy(w, w.cities[city], id));
          return sum + (prices.length ? Math.min(...prices) : GOODS[id].base) * n * batches;
        }, 0);
        const margin = value - materials - 2 * G.BUILDINGS.confectionery.upkeep;
        const fee = recipe.lock ? tech.price : 0;
        const prospect = margin * Math.floor(remaining / 14) - fee;
        return margin > 0 && prospect > 0 ? [{ recipe, tech, fee, prospect }] : [];
      }).sort((a, b) => b.prospect - a.prospect);
      const best = options[0];
      craftEnabled = false;
      if (best && P.silver > spare() + best.fee + (b ? 0 : G.BUILDINGS.confectionery.cost)) {
        if (best.fee && !G.buyTech(w, best.tech.id).ok) return;
        if (!b) {
          const result = G.build(w, 'kohaku', 'confectionery');
          if (!result.ok) return;
          confectionery = P.buildings.find(x => x.id === result.building);
          trace?.push(['workshop', w.day, 'kohaku']);
        } else {
          confectionery = b;
        }
        craftEnabled = true;
        if (craftedRoute?.name !== best.recipe.name) {
          lastRecipeDay = w.day;
          craftedRoute = best.recipe;
          trace?.push(['recipe', w.day, best.recipe.name]);
        }
      } else {
        if (b) G.setBuilding(w, b.id, { active: false });
        return;
      }
    }
    if (confectionery && craftedRoute) {
      G.setBuilding(w, confectionery.id, { recipe: craftedRoute.name, autoBuy: true, priceCap: 1.1, active: craftEnabled });
    }
  }

  let expedition;
  let riceStop;
  let teaSupply;
  const settlerChecks = new Set();
  function settlers() {
    const target = [w.cities[post], w.cities[post2]].filter(Boolean).sort((a, b) => b.pop - a.pop)[0];
    if (expedition) {
      if (l.settlers || l.travel) return;
      G.resumeOrder(w, l.id);
      expedition = null;
    }
    if (w.day < 150 || !l.order || target.pop >= 3000) return;
    const cost = G.settlerCost(w, target.id);
    const route = G.findPath(w, 'kome', target.id, l.transport);
    const growth = Math.max(0, G.growthPerDay(target, w));
    const behind = target.pop < 2800 && (
      target.pop * (1 + growth) ** Math.max(30, 443-w.day) < 3000 ||
      (target.pop < 2400 && w.cities.kohaku.pop / 8000 > target.pop / 3000)
    );
    const funds = P.silver >= spare() + cost;
    const receiver = G.settleCheck(w, target.id);
    const source = G.settlerSourceCheck(w, w.cities.kome);
    const pending = l.order.pauseNext === 'kome' || (!l.travel && l.order.paused && l.city === 'kome');
    if (behind && funds && !riceStop && !pending && ((target.dietAvg?.rice ?? 0) < G.BALANCE.settlerDietLine || !G.dwellingStatus(target, G.cityTier(target)).ok)) {
      riceStop = target.id;
      order(l, [stop('kome', [['rice', 12]], []),
        stop(riceStop, [], ['rice', 'pottery', 'tea']),
        stop('kohaku', [['pottery', 6], ['tea', 4, 90]], ['rice', 'pottery', 'tea'])]);
      trace?.push(['rice', w.day, riceStop]);
    }
    if (g.housing === 'make' && behind && funds && G.hasPresence(w, target.id) &&
        !G.dwellingStatus(target, G.cityTier(target)).ok) {
      for (const type of ['kiln','tea_garden']) {
        if (target.district.buildings.some(b => b.type === type)) continue;
        const tile = placeable(target, type)[0];
        if (tile && G.placeProducer(w, target.id, type, ...tile).ok) {
          trace?.push(['housing-producer', w.day, target.id, type]);
        }
      }
    }
    if (g.housing === 'route' && behind && funds && !teaSupply && !G.dwellingStatus(target, G.cityTier(target)).ok) {
      const courier = P.merchants.find(m => ['dates','south'].includes(m.job?.label) && m.order && !m.order.altOn);
      if (courier && order(courier, [stop('seikai', [['tea', G.cargoCap(courier), 120]], []),
        stop(target.id, [], ['tea'])])) {
        teaSupply = target.id;
        trace?.push(['tea-supply', w.day, teaSupply, courier.id]);
      }
    }
    if (behind && funds) {
      const reason = receiver?.includes('食卓') ? 'diet' : receiver?.includes('糖度') ? 'glucose' :
        receiver?.includes('住居') ? 'housing goods' : receiver?.includes('空き地') ? 'space' :
        receiver ? 'wait' : source ? 'source' : 'ready';
      if (!settlerChecks.has(reason)) {
        settlerChecks.add(reason);
        trace?.push(['settler-check', reason, w.day, Math.round(target.pop), receiver ?? source]);
      }
    }
    const ready = behind && funds && route && !route.desertDays && route.days < G.BALANCE.settlerCarry &&
      !receiver && !source && (target.settlerGroups || 0) < G.BALANCE.settlerMax;
    if (!ready) {
      if (l.order.pauseNext === 'kome' || (!l.travel && l.order.paused && l.city === 'kome')) G.resumeOrder(w, l.id);
      return;
    }
    G.pauseOrderAtNext(w, l.id, 'kome');
    if (l.travel || l.city !== 'kome') return;
    const lines = Object.entries(l.cargo).filter(([good, qty]) => qty >= 1 && G.cityWants(w.cities.kome, good))
      .map(([good, qty]) => ({ good, qty: -Math.floor(qty) }));
    if (lines.length) sellCargo(w, l, lines);
    if (!G.sendSettlers(w, l.id, target.id).ok) {
      G.resumeOrder(w, l.id);
      return;
    }
    const result = G.travel(w, l.id, target.id);
    if (!result.ok) throw Error(result.error);
    expedition = target.id;
    trace?.push(['settlers', w.day, target.id, cost, G.settlerGroup(w), result.days]);
  }

  while (!w.finished && w.day < cutoff) {
    coastal?.step();
    if(g.mode && w.scenario.gangs){
      const sig=G.knownGangs(w).filter(x=>g.mode!=='react'||w.day>=x.start).map(x=>x.id+':'+(w.day>=x.start)).join(',');
      for(const m of P.merchants)if(m.job?.label==='silk'&&m.order){
        const stops=safeStops(m,m.job.stops());
        const nextSig=g.gangAware?JSON.stringify(stops.map(s=>s.city)):sig;
        if(m.gangSig!==nextSig){m.gangSig=nextSig;order(m,stops,0,true);}
      }
    }
    // 雇う: 交易所か琥珀京で
    if (hired < want.length && P.merchants.length < G.merchantCap(w) && P.silver > G.hireCost(w) + Math.max(g.hireMargin,g.reserve)) {
      const r = G.hireMerchant(w, 'kohaku');
      if (r.ok && g.kind==='copy' && opt.has('post2') && fam==='kibi' && hired===1 && !want.includes(feedJob)) want.splice(1,0,feedJob);
      if (r.ok && g.kind==='copy' && opt.has('post2') && fam==='budou' && hired===2 && !want.includes(sugarJob)) want.splice(2,0,sugarJob);
      if (r.ok) { const m = G.getMerchant(w, r.merchant); const job = want[hired++]; m.job = job; log('hire', m.name, job.t); }
    }
    for (const m of P.merchants) {
      if (!m.job || m.order || m.travel || coastal?.controls(m)) continue;
      if (m.job.ready && !m.job.ready()) continue;
      if (m.job.t !== m.transport) {
        if (G.canBuyTransportAt(w, w.cities[m.city], m.job.t) && P.silver > G.TRANSPORTS[m.job.t].cost + g.reserve) { const r = G.buyTransport(w, m.id, m.job.t); if (!r.ok) continue; }
        else if (m.city !== m.job.at) { G.travel(w, m.id, m.job.at); continue; } else continue;
      }
      order(m, m.job.stops(), m.job.guards || 0);
    }
    if(g.mode) {
      for(const m of P.merchants)for(const st of G.baseStops(m.order))for(const v of st.sell||[]){v.originalMin ??= v.min;v.min=v.originalMin;}
      if(g.surge)for(const m of P.merchants){const o=m.order;if(!o?.holding||!o.altOn||m.travel)continue;const a=o.alts.find(a=>a.id===o.altOn);const x=G.knownShifts(w).find(x=>x.id===a?.shift);const st=o.stops[o.next];if(x&&st?.waitFor&&w.day+(G.findPath(w,m.city,x.fair,m.transport)?.days??999)>=G.fairEnd(x)-3){delete st.waitFor;G.resumeOrder(w,m.id);}}
      for(const x of G.knownShifts(w)) {
        if(g.mode==='react' && w.day<x.start) continue;
        let covered=0;
        const source=x.good==='silk'?'hari':(fam==='kibi'?post:post2);
        const already=m=>G.baseStops(m.order).some(s=>(s.sell||[]).some(v=>v.good===x.good));
        const candidates=P.merchants.filter(m=>m.order && !coastal?.controls(m) && (g.surge ? m.job && (already(m) || (x.good==='silk'&&m.transport==='camel') || (x.good==='whitesugar'&&m.job.label!=='silk'&&(P.warehouses[source]?.stock.whitesugar||0)>=8)) : already(m))).sort((a,b)=>Number(already(b))-Number(already(a)));

        for(const m of candidates) {
          if(covered>=x.want-(x.others||0)-(x.sold||0)) break;
          const route=source&&G.findPath(w,source,x.fair,m.transport);
          const need=route?G.foodNeeded(w,m,route.desertDays):0;
          const capacity=g.surge?Math.max(1,G.cargoCap(m)-need-1):(x.good==='silk'?20:18);
          const quantity=Math.min(x.want-covered,capacity);
          if((m.order.alts||[]).some(a=>a.shift===x.id)){covered+=m.fairCap?.[x.id]||capacity;continue;}
          let draft=G.altDraftFor(w,m,x);
          if(!draft && g.surge){const source=x.good==='silk'?'hari':(fam==='kibi'?post:post2);if(source)draft=[stop(source,x.good==='silk'?[[x.good,quantity,GOODS[x.good].base*3]]:[]),stop(x.fair,[],[x.good])];if(draft&&x.good==='whitesugar')draft[0].load=[x.good];}
          if(!draft)continue;
          draft[0].buy=draft[0].buy.filter(v=>v.good===x.good).map(v=>({...v,qty:g.surge?quantity:Math.min(x.want-covered,x.good==='silk'?32:20),...(g.surge?{max:GOODS[x.good].base*3}:{})}));
          draft[0].load=(draft[0].load||[]).filter(v=>String(v).split('*')[0]===x.good);
          draft[1].sell=draft[1].sell.filter(v=>v.good===x.good);
          if(g.surge){draft[0].waitFor={good:x.good,qty:quantity};draft[0].sell=[...(draft[0].sell||[]),...G.PROVISIONS.map(good=>({good,min:0,keep:need}))];}
          if(w.scenario.gangs)draft=safeStops(m,draft);
          const win=G.altWindowFor(w,m,x,draft);
          if(!win.late){const rr=G.setOrderAlt(w,m.id,{stops:fireStops(w,draft),from:win.from,until:win.until,shift:x.id});if(rr.ok){covered+=capacity;m.fairCap??={};m.fairCap[x.id]=capacity; decisions.push({day:w.day,shift:x.id,merchant:m.id,good:x.good,fair:x.fair,want:x.want,arrive:win.arrive,quantity});}}
        }
        for(const m of candidates) for(const st of G.baseStops(m.order)) for(const v of st.sell||[]) if(st.city===x.low&&v.good===x.good)v.min=w.day>=x.start && w.day<x.end?g.holdMin||100:v.originalMin;
      }
    }
    const k = w.cities.kohaku;
    if (g.sinks) {
      if (g.port) portShips();
      else standardShips();
      settlers();
    }
    if(g.kind==='warehouse'&&w.day>=(g.releaseDay??1000))for(const m of P.merchants)if(m.job?.label==='silk'&&m.order){const st=m.order.stops.find(x=>x.city==='kohaku');st.load=['silk','spice'];st.sell=[{good:'silk',min:0},{good:'spice',min:0}];}
    if(g.kind==='warehouse'&&!P.branches.includes('kohaku')&&P.silver>G.branchCost(w)+g.reserve) G.buildBranch(w,'kohaku');
    if(g.fairRoad && g.detour && P.silver>g.roadAt)for(const fair of g.detour){w._fairRoads??={};if(w._fairRoads[fair])continue;const path=G.planPath(w,post,fair,'trail');if(path&&P.silver>path.cost+g.reserve){const result=G.buildPath(w,post,fair,'trail');if(result.ok)w._fairRoads[fair]=true;}}
    if(g.road&&!w._roadDone&&P.silver>g.roadAt){const p=G.planPath(w,post,'kohaku','trail');if(p&&P.silver>p.cost+g.reserve){G.buildPath(w,post,'kohaku','trail');w._roadDone=true;}}
    const cp=fam==='kibi'?post:post2;
    if(g.kind==='sweets'&&cp&&P.buildings.some(b=>b.type==='mill')&&!P.buildings.some(b=>b.type==='confectionery')&&P.silver>1200+g.reserve) {const r=G.build(w,cp,'confectionery');if(r.ok)G.setBuilding(w,P.buildings.at(-1).id,{recipe:'菓子づくり'});}
    for(const b of P.buildings)if(!g.port || b!==confectionery)G.setBuilding(w,b.id,{active:P.silver>g.reserve+30});
    if (g.port) sweets();

    if (opt.has('post2') && !post2 && P.silver > G.postCost(w) + Math.max(g.postMargin,g.reserve)) {
      const other = fam === 'budou' ? '甘蔗平原' : 'ぶどう高原';
      secondSite ??= G.foundSites(w,40).find(x=>x.preview.hamlets.some(hm=>hm.name===other)) || false;
      const s2=secondSite;
      if (s2) { const r = G.foundPost(w, s2.x, s2.y); if (r.ok) { post2 = r.id; log('post2', other); } }
    }
    const canePost = fam === 'kibi' ? post : post2;
    if (canePost && opt.has('mill')) {
      const pc0 = w.cities[canePost];
      if (pc0.grade === 0 && P.silver > 900 + g.reserve && G.hasPresence(w, canePost)) { G.expandMarket(w, canePost); log('grade1 for mill'); }
      if (pc0.grade >= 1 && !P.buildings.length && P.silver > 450 + g.reserve) { const r = G.build(w, canePost, 'mill'); log('mill', r.ok, r.error || ''); }
      if (P.buildings.length && (g.sinks ? !['player','licensed'].includes(w.techs?.refinery) : !w.techs?.refinery) && P.silver > Math.max(g.techAt, (g.sinks && w.techs?.refinery === 'rival' ? 1440 : 1200) + g.reserve) && opt.has('refinery')) { G.buyTech(w, 'refinery'); log('refinery'); }
    }
    if (fam === 'kibi' && false) {
      const pc0 = w.cities[post];
      if (pc0.grade === 0 && P.silver > 900 + g.reserve) { G.expandMarket(w, post); log('grade1 for mill'); }
      if (pc0.grade >= 1 && !P.buildings.length && P.silver > 450 + g.reserve) { const r = G.build(w, post, 'mill'); log('mill', r.ok, r.error || ''); }
      if (P.buildings.length && (g.sinks ? !['player','licensed'].includes(w.techs?.refinery) : !w.techs?.refinery) && P.silver > Math.max(g.techAt, (g.sinks && w.techs?.refinery === 'rival' ? 1440 : 1200) + g.reserve) && opt.has('refinery')) { G.buyTech(w, 'refinery'); log('refinery'); }
    }
    // 交易所の格上げ
    for (const pid of [post, post2].filter(Boolean)) {
      const pc = w.cities[pid];
      const cost = G.expandCost(w, pid);
      if (cost && pc.pop > G.housingCap(pc, G.cityTier(pc)) * 0.85 && P.silver > cost + Math.max(g.upMargin,g.reserve)) { const r = G.expandMarket(w, pid); if (r.ok) log('upgrade', pc.name, pc.grade); }
    }
    // 琥珀京の需要施設
    if (opt.has('civics') && w.day > 60) {
      for (const t of ['academy', 'temple', 'palace', 'teahouse']) {
        if (G.civicCheck(w, 'kohaku', t)) continue;
        if (P.silver > G.civicCost(w, t) + Math.max(g.civicMargin,g.reserve)) { const r = G.buildCivic(w, 'kohaku', t); if (r.ok) log('civic', t); }
      }
    }
    if (opt.has('fields') && w.day > FSTART && k.pop < (opt.has('cap') ? 8400 : 1e9) && G.hasPresence(w, 'kohaku')) {
      for (const [g, type] of [['wheat', 'wheat_farm'], ['millet', 'millet_field']]) {
        if ((k.diet[g] || 0) > 0.47 || P.silver < G.producerCost(w, type) + Math.max(g.fieldMargin,g.reserve)) continue;
        // 建設中の畑があれば待つ
        if (k.district.buildings.some((b) => b.type === type && b.readyDay > w.day)) continue;
        const tiles = placeable(k, type);
        if (!tiles.length) { if (!k.noTile) log('no tile', type); k.noTile = 1; continue; }
        const r = G.placeProducer(w, 'kohaku', type, tiles[0][0], tiles[0][1]);
        if (!r.ok) log('place fail', r.error);
      }
    }
    if (opt.has('donate') && G.goalsStatus(w)[0].p < 1 && k.glucose > 110 && !(k.donatedUntil > w.day) && P.silver > G.donateCost(w, 'kohaku') + Math.max(g.donateMargin,g.reserve)) { G.donate(w, 'kohaku'); log('donate'); }
    step();
    // Wage/upkeep can transiently take cash below zero even with zero guards.
    // Never let an insolvent order network circulate indefinitely: permit only
    // existing deliveries to restore cash within a fixed 30-day grace period.
    debtDays=P.silver<0?debtDays+1:0;
    if(debtDays>=30)break;
    if (w.day % 30 === 0) log(dairy());
  }
  const day=w.finished?.rank!=='C'&&w.finished?.day ? w.finished.day:null;
  const maximum=Math.max(...achieved.map(x=>x??Infinity));
  return {
    ...(verbose ? { rush: rushResults(w) } : {}),
    freight: coastal?.results(),
    coastalDelivered: w.coastalFreight?.map(f => f.delivered) || [],
    produced: w.stats.produced,
    sold: w.stats.soldTotal,
    workshop: P.buildings.some(b => b.type === 'confectionery'),
    settled: w.stats.settled || 0,
    fairs: [...fairRecords.values()],
    publicEvents,
    decisions,
    seed,
    day,
    rank: w.finished?.rank || 'C',
    achieved,
    last: w.finished?.win ? beforeTickUnmet : achieved.flatMap((d, i) => d === maximum ? [i] : []),
    unmet: G.goalsStatus(w).flatMap((goal, i) => goal.done ? [] : [i]),
    revenues,
    profit: P.merchants.map(m => ({ label: m.job?.label || m.name, profit: m.order?.profit || 0 })),
    revenueTotal: w.stats.revenue,
    minSilver,
    stopDay: w.day,
    netWorth: G.netWorth(w),
    soldValue: w.stats.soldValue,
  };
}


export function simulateS8(label, seed, { trial, trace, fire, verbose } = {}) {
  const freight = freightTypes.find(type => type.label === label);
  const base = s8Types.find(type => type.label === (freight?.base ?? label));
  if (!base) throw Error(`不明な s8 の型: ${label}`);
  return play(base.g, seed, 900, { trial, freight: freight?.policy, trace, fire, verbose });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      seed: { type: 'string', default: '1' },
      trial: { type: 'string' },
      fire: { type: 'boolean' },
      verbose: { type: 'boolean' },
    },
  });
  const seed = Number(values.seed);
  if (!Number.isSafeInteger(seed)) throw Error('種は整数で指定する');
  const labels = positionals.length ? positionals : s8Types.map(type => type.label);
  for (const label of labels) {
    const trace = [];
    const { rank, day, freight, rush } = simulateS8(label, seed, { ...values, trace });
    const shipPurchases = trace.filter(event => event[0] === 'ship');
    console.log(JSON.stringify({ label, seed, rank, day, freight, shipPurchases, rush }));
  }
}
