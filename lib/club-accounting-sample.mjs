import { OPENING_WEEK } from './club-accounting.mjs';
import { suggestedPayments } from './game-history.mjs';

const WEEK = 7 * 86400000;
const names = ['Asha', 'Dev', 'Kiran', 'Leena', 'Neel', 'Tara'];
const example = [
  [3200, -900, -1600, 750, -1800, 350],
  [-800, 2600, -500, -1100, 400, -600],
  [1700, -1450, 650, -400, -1050, 550],
  [-1200, 900, -250, 1400, 0, -850],
];

// Display-only fixtures. Never put these synthetic IDs or results into game or payment storage.
export function sampleClubAccounting(environment, now = Date.now()) {
  if (environment !== 'staging') return undefined;
  const start = OPENING_WEEK + Math.floor((now - OPENING_WEEK) / WEEK) * WEEK;
  const roster = names.map((name, i) => ({ id: 'sample-' + i, name }));
  const weeks = example.map((values, index) => ({
    start: start - (3 - index) * WEEK,
    end: start - (2 - index) * WEEK,
    current: index === 3,
    pending: false,
    paid: false,
    gameCount: [4, 5, 3, 2][index],
    totals: roster.map((p, i) => ({ ...p, net: values[i] })),
  }));
  function cycle(scope) {
    const totals = roster.map((p, i) => ({ ...p, net: scope.reduce((total, w) => total + w.totals[i].net, 0) }));
    return { start: weeks[0].start, weeks: scope, totals };
  }
  function preview(scope, current) {
    const result = cycle(scope);
    return {
      ...result,
      id: current ? 'sample-current' : 'sample-completed',
      end: current ? null : start,
      payments: suggestedPayments(result.totals, [undefined, undefined]),
    };
  }
  return {
    weekly: [...weeks].reverse(), monthly: cycle(weeks), roster, history: [], canUndo: false,
    previews: { completed: preview(weeks.slice(0, -1), false), current: preview(weeks, true) },
  };
}
