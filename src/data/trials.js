export const TRIALS = ['s6MarketCap'];
export const trialIds = (trial) => [...new Set(trial.split(',').filter((id) => TRIALS.includes(id)))];
export const hasTrial = (world, id) => world?.trials?.includes(id) ?? false;

export const S6_MARKET_CAP = 120;
