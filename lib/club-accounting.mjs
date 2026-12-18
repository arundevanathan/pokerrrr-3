import { aggregateGames, householdPair, suggestedPayments } from './game-history.mjs';

export const SETTLEMENT_PREFIX = 'club-settlement:';
export const OPENING_WEEK = Date.parse('2026-12-07T06:00:00+05:30');
const WEEK = 7 * 86400000;
const HOUR = 3600000;

// The regular calendar is anchored to Monday at 06:00 IST. Sunday evening
// (18:00 IST or later) early closes replace the imminent Monday boundary.
export function accountingWeeks(now, settlements) {
  const cuts = settlements.filter(s => s.early).map(s => s.end).sort((a, b) => a - b);
  const weeks = [];
  let start = Math.min(OPENING_WEEK, regularStart(now)) - 2 * WEEK;
  let cutIndex = 0;
  do {
    let end = regularStart(start) + WEEK;
    if (start !== regularStart(start) && end - start <= 12 * HOUR) end += WEEK;
    const cut = cuts[cutIndex];
    if (cut > start && cut <= end) {
      end = cut;
      cutIndex++;
    }
    weeks.push({ start, end });
    start = end;
  } while (start <= now);
  return weeks;
}

function regularStart(time) {
  return OPENING_WEEK + Math.floor((time - OPENING_WEEK) / WEEK) * WEEK;
}

const shortDate = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short'
});
const fullDate = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric'
});

export function formatAccountingRange(start, end, compact = false) {
  if (end === null) return `${fullDate.format(start)} – Today`;
  // Monday's 06:00 rollover completes Sunday. Early closes end on the
  // actual last included date, even when two cycles share that date.
  const last = end === regularStart(end) ? end - 24 * HOUR : end - 1;
  return (compact ? shortDate : fullDate).formatRange(start, Math.max(start, last));
}

function sumHousehold(totals, roster) {
  const [dunzo, ishita] = householdPair(totals, roster);
  const household = totals.filter(p => p.id === dunzo || p.id === ishita);
  const net = household.reduce((sum, p) => sum + p.net, 0);
  if (net > 0 && !ishita) throw new Error('An Ishita account is required to receive the household payment.');
  if (net < 0 && !dunzo) throw new Error('A Dunzo account is required to make the household payment.');
  if (!Number.isSafeInteger(net)) throw new Error('Settlement exceeds the supported chip limit');
  return suggestedPayments([
    ...totals.filter(p => p.id !== dunzo && p.id !== ishita),
    ...(net ? [{ id: net > 0 ? ishita : dunzo, name: net > 0 ? 'Ishita' : 'Dunzo', net }] : [])
  ], [undefined, undefined]);
}

export function orderAccountingGames(records) {
  return records.map(game => ({ game, at: game.createdAt ?? game.closedAt }))
    .sort((a, b) => a.at - b.at || a.game.code.localeCompare(b.game.code));
}

export function accountingView({ now, settlements, records, ordered = orderAccountingGames(records), active, roster }) {
  const paid = settlements.filter(s => !s.reversedAt).sort((a, b) => a.end - b.end);
  const cycleStart = paid.at(-1)?.end ?? OPENING_WEEK;
  const calendar = accountingWeeks(now, settlements);
  const relevant = calendar.filter((week, i) => week.start >= cycleStart || i >= calendar.length - 3);
  let cursor = 0, hi = ordered.length;
  while (cursor < hi) {
    const mid = (cursor + hi) >>> 1;
    if (ordered[mid].at < relevant[0].start) cursor = mid + 1;
    else hi = mid;
  }
  const weeks = relevant.map(week => {
    const games = [];
    while (cursor < ordered.length && ordered[cursor].at < week.end) {
      const entry = ordered[cursor++];
      if (entry.at >= week.start) games.push(entry.game);
    }
    const pending = Boolean(active && active.createdAt >= week.start && active.createdAt < week.end);
    return {
      ...week,
      games,
      pending,
      current: now >= week.start && now < week.end,
      paid: week.end <= cycleStart
    };
  });
  const open = weeks.filter(week => week.start >= cycleStart);
  const summarize = ({ games, ...week }) => ({ ...week, gameCount: games.length, totals: aggregateGames(games) });
  function preview(includeCurrent) {
    const scope = [];
    for (const week of open) {
      if (week.pending || week.current && !includeCurrent) break;
      scope.push(week);
    }
    const games = scope.flatMap(week => week.games);
    if (includeCurrent && !scope.at(-1)?.current) {
      return { error: 'Wait for the unfinished game to end before including the current week.' };
    }
    if (!games.length) return { error: 'No finalized games in this settlement scope.' };
    const totals = aggregateGames(games);
    const payments = sumHousehold(totals, roster);
    const last = scope.at(-1);
    return {
      start: cycleStart,
      end: last.current ? null : last.end,
      early: last.current,
      weeks: scope.map(summarize),
      totals,
      payments,
      gameCount: games.length,
      games: games.map(({ code, createdAt, closedAt }) => ({ code, createdAt, closedAt }))
    };
  }
  return {
    weekly: weeks.slice(-3).reverse().map(summarize),
    monthly: {
      start: cycleStart,
      weeks: open.map(summarize),
      totals: aggregateGames(open.flatMap(week => week.games))
    },
    history: paid.reverse(),
    preview
  };
}
