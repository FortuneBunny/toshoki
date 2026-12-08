export const TRIALS = ['s6Carrack', 's8Port', 'hayamimiEvent', 'kaitakuFirstFree', 's5Relax'];
export const trialIds = (trial) => [...new Set(trial.split(',').filter((id) => TRIALS.includes(id)))];
export const hasTrial = (world, id) => world?.trials?.includes(id) ?? false;

export const S6_CARRACK_DAY = 140;
export const S8_GOOD_BASES = { sugarart: 162 };
export const FREE_FESTIVALS = { city: 'topPost', first: [90, 120], gap: [50, 70], lead: 30, days: 10 };
export const HAYAMIMI_EVENT_BONUS = 5;
export const S5_RELAX = { relaxAfter: 340, anyAfter: 390 };
