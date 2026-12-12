import { eventSaleAt, hayamimiEventSale, isRawWorkshopInput, isRushSweet, outsideSellSpread } from '../core/market.js';
import { HAYAMIMI_EVENT_BONUS } from '../data/heirlooms.js';
import { portMarketSale } from '../core/markets.js';
import { postCost } from '../core/posts.js';
import { expandCost } from '../core/actions.js';

export function postCostText(world, cityId) {
  const cost = cityId === undefined ? postCost(world) : expandCost(world, cityId);
  if (cost === null) return '';
  const normal = cityId === undefined ? postCost(world, { beforeHeirloom: true }) : expandCost(world, cityId, { beforeHeirloom: true });
  const rate = world.player.mods?.postCost ?? 1;
  const discount = rate === 0.5 ? '半額' : `${Math.round((1 - rate) * 100)}%引き`;
  return `${cost}銀${cost < normal ? `（開拓魂で${discount}・もとは${normal}銀）` : ''}`;
}

export function outsideFeeText(world, city) {
  const rate = outsideSellSpread(world, city);
  return rate > 1 ? `手数料×${rate}（開拓魂）` : '';
}

export function sellHeirloomText(world, city, good, merchant) {
  const { mods } = world.player;
  if (mods?.rawInputSell && isRawWorkshopInput(good)) return `材料の売値 −${Math.round((1 - mods.rawInputSell) * 100)}%（職人気質）`;
  if (mods?.rushSweetSell && isRushSweet(city, good)) return 'ラッシュ中の甘味の売値 +25%（甘味狂）';
  if (world.player.heirloom === 'hayamimi') {
    const atPortMarket = merchant && portMarketSale(world, merchant, city, good);
    if (hayamimiEventSale(world, city, good, atPortMarket)) return `催しの売値 +${HAYAMIMI_EVENT_BONUS}%（早耳）`;
    if (mods?.sell && !eventSaleAt(world, city, good) && !atPortMarket) return 'ふつうの売値 −3%（早耳）';
  }
  return '';
}
