import { isRawWorkshopInput, isRushSweet, outsideSellSpread } from '../core/market.js';
import { postCost } from '../core/posts.js';
import { expandCost } from '../core/actions.js';

export function postCostText(world, cityId) {
  const cost = cityId === undefined ? postCost(world) : expandCost(world, cityId);
  if (cost === null) return '';
  const normal = cityId === undefined ? postCost(world, { beforeHeirloom: true }) : expandCost(world, cityId, { beforeHeirloom: true });
  return `${cost}銀${cost < normal ? `（開拓魂で半額・もとは${normal}銀）` : ''}`;
}

export function outsideFeeText(world, city) {
  const rate = outsideSellSpread(world, city);
  return rate > 1 ? `手数料×${rate}（開拓魂）` : '';
}

export function sellHeirloomText(world, city, good) {
  const { mods } = world.player;
  if (mods?.rawInputSell && isRawWorkshopInput(good)) return '材料の売値 −20%（職人気質）';
  if (mods?.rushSweetSell && isRushSweet(city, good)) return 'ラッシュ中の甘味の売値 +25%（甘味狂）';
  if (world.player.heirloom === 'hayamimi' && mods?.sell) return 'ふつうの売値 −3%（早耳）';
  return '';
}
