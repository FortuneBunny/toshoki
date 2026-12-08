export const TRIALS = [];
export const trialIds = (trial) => [...new Set(trial.split(',').filter((id) => TRIALS.includes(id)))];
export const hasTrial = (world, id) => world?.trials?.includes(id) ?? false;
