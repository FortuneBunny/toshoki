const common = {
  family: 'budou', fieldDay: 20, reserve: 200, hireMargin: 400, postMargin: 200,
  techAt: 3200, upMargin: 300, civicMargin: 800, fieldMargin: 200, donateMargin: 1500,
  donate: true, molasses: 0, wheat: 12, wait: 6, sugarTransport: 'donkey',
  scale: 1, road: true, roadAt: 2500, min: 100,
};

const routes = [
  ['minimum', { kind: 'minimum' }],
  ['silk', { family: 'kibi', kind: 'silk', fieldDay: 45, techAt: 1600, molasses: 6, wait: 18, road: false }],
  ['nosilk', { family: 'kibi', kind: 'sweets', fieldDay: 5, techAt: 1600, upMargin: 400, molasses: 3, wait: 12, scale: 1.6, road: false }],
  ['copy', { kind: 'copy', releaseDay: 360 }],
  ['sugar', { kind: 'sugar', releaseDay: 360 }],
  ['warehouse-reserve600', { kind: 'warehouse', reserve: 600, hireMargin: 700, releaseDay: 200 }],
  ['road-detour-kitaichi', { kind: 'minimum', detour: ['kitaichi'], fairRoad: true }],
  ['full-read-copy', { kind: 'copy', mode: 'read', surge: true }],
  ['full-react-copy', { kind: 'copy', mode: 'react', surge: true }],
];

const variations = [
  ['', {}, routes],
  ['-sinks', { sinks: true }, routes],
  ['-sinks-port', { sinks: true, port: true }, routes],
  ['-sinks-canal', { sinks: true, port: true, q10: 'canal' }, [routes[1], routes[7], routes[8]]],
  ['-sinks-craft', { sinks: true, port: true, q10: 'craft' }, [routes[1], routes[7], routes[8]]],
];

export const s8Types = variations.flatMap(([suffix, options, members]) => members.map(([label, route]) => ({
  label: label + suffix,
  mode: route.mode || 'fixed',
  g: { ...common, ...route, ...options },
})));
