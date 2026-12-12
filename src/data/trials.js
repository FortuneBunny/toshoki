import { BALANCE as B } from './balance.js';
import { igniteEnabled } from './goods.js';

export const TRIALS = ['s6Winter173', 'rushBoost'];
export const trialIds = (trial) => [...new Set(trial.split(',').filter((id) => TRIALS.includes(id)))];
export const trialApplies = (world, id) => id === 'rushBoost' ? !!world?.scenario && igniteEnabled(world) : world?.scenarioId === id.slice(0, 2);
export const hasTrial = (world, id) => !!world?.trials?.includes(id) && trialApplies(world, id);
export const rushRules = (world) => hasTrial(world, 'rushBoost') ? B.trials.rushBoost : B;
