export const TRIALS = ['s6Winter173', 's5PassHold', 's5FestRipe', 's8CoastalFreight150'];
export const trialIds = (trial) => [...new Set(trial.split(',').filter((id) => TRIALS.includes(id)))];
export const hasTrial = (world, id) => world?.scenarioId === id.slice(0, 2) && (world.trials?.includes(id) ?? false);
