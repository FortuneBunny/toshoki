import { HAYAMIMI_EVENT_BONUS } from './trials.js';

// 家訓は達成で解放。フリープレイと達成済みのシナリオで1つ選べる。
// mods の意味（world.player.mods に入る）:
//   postCost 交易所の開設・格上げ費用の倍率 / outsideSellSpread 自分の交易所以外で売る手数料の倍率
//   batchBonus 工房の1日の回数の上乗せ / rawInputSell 加工品以外の工房材料の売値の倍率
//   rushSweetSell ラッシュ中の甘味の売値の倍率 / rushGrowth ラッシュの育ちの上乗せの倍率
//   extraCrashDays クラッシュに足す日数 / noticeLead 予告を早める日数 / sell ふつうの売値の増減
export const HEIRLOOMS = {
  kaitaku: { name: '開拓魂', unlock: 's1', plus: '交易所の開設・格上げ費用 −50%', minus: '自分の交易所以外で売る手数料 ×1.5、格上げしていない交易所に維持費 毎日2銀', mods: { postCost: 0.5, outsideSellSpread: 1.5 } },
  shokunin: { name: '職人気質', unlock: 's3', plus: '工房が1日に1回多く動く', minus: '加工品以外の工房材料をそのまま売ると −20%', mods: { batchBonus: 1, rawInputSell: 0.8 } },
  amamikyou: { name: '甘味狂', unlock: 's5', plus: 'ラッシュ中の甘味の売値 +25%、育ちの上乗せ ×1.5', minus: 'クラッシュが6日長い', mods: { rushSweetSell: 1.25, rushGrowth: 1.5, extraCrashDays: 6 } },
  hayamimi: { name: '早耳', unlock: 's7', plus: '大祭・隊商市・港の市・売り場の交代の予告が10日早い', minus: 'ふつうの売値 −3%', mods: { noticeLead: 10, sell: -0.03 } },
};

const LEGACY_UNLOCKS = { shousai: 's1', kenyaku: 's2', shokunin: 's3', youjin: 's4', jinbou: 's5', kenkyaku: 's6', motode: 's7' };

export function heirloomDetails(k, trials = []) {
  const rule = HEIRLOOMS[k];
  if (k === 'hayamimi' && trials.includes('hayamimiEvent')) return { ...rule, plus: `${rule.plus}、隊商市・港の市・大祭の対象の売値 +${HAYAMIMI_EVENT_BONUS}%` };
  if (k === 'kaitaku' && trials.includes('kaitakuFirstFree')) return { ...rule, minus: rule.minus.replace('交易所に維持費', '交易所の2つ目から維持費') };
  return rule;
}

export const heirloomText = (k, trials) => {
  const { name, plus, minus } = heirloomDetails(k, trials);
  return `${name}（${plus}／${minus}）`;
};

// そのシナリオを達成すると解放される家訓
export const heirloomFor = (scenarioId) => Object.keys(HEIRLOOMS).find((k) => HEIRLOOMS[k].unlock === scenarioId) || null;

export function migrateCampaignHeirlooms(campaign) {
  const current = (k) => Object.hasOwn(HEIRLOOMS, k) ? k : heirloomFor(LEGACY_UNLOCKS[k]);
  campaign.unlocked = [...new Set([...(campaign.unlocked || []), ...(campaign.heirlooms || [])].map(current).filter(Boolean))];
  campaign.lastHeirloom = current(campaign.lastHeirloom);
  delete campaign.heirlooms;
  return campaign;
}

// 効果が消えた古い家訓も、結果には残す。
export const resultHeirloom = (world) => world.player.heirloom || world.retiredHeirloom || null;

// 予定は世界を作る日に決まる。知らせは1日目から届く。
export const noticeDay = (world, day) => Math.max(1, day - (world.player.mods?.noticeLead || 0));

export function noticeLeadText(world, original, announced) {
  const days = Math.max(1, original) - announced;
  return world.player.heirloom === 'hayamimi' && days > 0 ? `（早耳で${days}日早く）` : '';
}

export function heirloomUnavailable(scenarioId, key, trials = []) {
  return scenarioId === 'free' && key === 'hayamimi' && !trials.includes('hayamimiEvent') ? 'フリープレイには早まる予告がない' : '';
}

export function selectableHeirlooms(scenarioId, campaign, trials) {
  if (scenarioId !== 'free' && !campaign.cleared[scenarioId]) return [];
  return campaign.unlocked.filter((k) => Object.hasOwn(HEIRLOOMS, k) && !heirloomUnavailable(scenarioId, k, trials));
}

export function recordCampaignResult(campaign, world) {
  const { scenarioId, finished } = world;
  const heirloom = resultHeirloom(world);
  if (heirloom) {
    campaign.withHeirloom ??= {};
    const byHeirloom = (campaign.withHeirloom[scenarioId] ??= {});
    // よい結果だけ残す（勝ちが先、同じランクなら早い方）
    const old = byHeirloom[heirloom];
    const order = ['C', 'B', 'A', 'S'];
    const score = (f) => (f?.win ? 1000 : 0) + order.indexOf(f?.rank) * 10;
    if (!old || score(finished) > score(old) || (score(finished) === score(old) && finished.win && (finished.day ?? Infinity) < (old.day ?? Infinity))) byHeirloom[heirloom] = { ...finished };
  } else if (finished.win) {
    const ranks = ['C', 'B', 'A', 'S'];
    if (ranks.indexOf(finished.rank) > ranks.indexOf(campaign.cleared[scenarioId])) campaign.cleared[scenarioId] = finished.rank;
  }
}
