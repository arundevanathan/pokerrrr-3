import test from 'node:test';
import assert from 'node:assert/strict';
import { accountingWeeks, formatAccountingRange, OPENING_WEEK } from '../lib/club-accounting.mjs';
import { clubAccounting } from '../server/club-accounting.mjs';

const at = value => Date.parse(value + '+05:30');
const next = at('2026-12-14T06:00:00');

test('leaderboard date ranges show inclusive club weeks and open cycles in IST', () => {
  assert.equal(formatAccountingRange(OPENING_WEEK, next, true), '7–13 Dec');
  assert.equal(formatAccountingRange(OPENING_WEEK, next), '7–13 Dec 2026');
  assert.equal(formatAccountingRange(OPENING_WEEK, null), '7 Dec 2026 – Today');
  const early = at('2026-12-10T22:00:00');
  assert.equal(formatAccountingRange(OPENING_WEEK, early), '7–10 Dec 2026');
  assert.equal(formatAccountingRange(early, next, true), '10–13 Dec');
  assert.equal(formatAccountingRange(early, early + 1), '10 Dec 2026');
  const yearEnd = formatAccountingRange(at('2026-12-28T06:00:00'), at('2027-01-04T06:00:00'));
  assert.equal(yearEnd.replace(/\s/g, ' '), '28 Dec 2026 – 3 Jan 2027');
});

const roster = [{ id: 'd', name: 'Dunzo' }, { id: 'i', name: 'Ishita' }, { id: 'v', name: 'Varun' }];
const [admin, , member] = roster;
function game(code, createdAt, [d, i, v] = [3000, 2000, -5000], closedAt = createdAt + 60000) {
  return {
    code, createdAt, closedAt, completed: 1,
    players: [d, i, v].map((net, index) => ({ ...roster[index], buyins: 5000, cashout: 5000 + net }))
  };
}
function fixture(...games) {
  const entries = new Map(games.map(g => ['session:' + g.code, g]));
  let queue = Promise.resolve();
  const store = {
    get: async key => entries.get(key),
    put: async (key, value) => { entries.set(key, value); },
    list: async ({ prefix, limit, startAfter }) => new Map([...entries].sort(([a], [b]) => a.localeCompare(b))
      .filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter)).slice(0, limit)),
    transaction(work) {
      const result = queue.then(() => work(store));
      queue = result.catch(() => {});
      return result;
    }
  };
  return {
    entries,
    run: (now, action, player = member) => clubAccounting(store, roster, player, action, now)
  };
}
const preview = includeCurrent => ({ type: 'preview', includeCurrent });
const confirm = (id, includeCurrent) => ({ type: 'confirm', includeCurrent, id });

test('opening week starts at zero while earlier games remain in weekly history', async () => {
  const f = fixture(game('OLD', OPENING_WEEK - 86400000));
  const result = await f.run(OPENING_WEEK);
  assert.equal(result.monthly.start, OPENING_WEEK);
  assert.equal(result.monthly.totals.length, 0);
  assert.equal(result.weekly[1].gameCount, 1);
  assert.match((await f.run(OPENING_WEEK, preview(false))).error, /No finalized games/);
});

test('completed-only confirmation covers old weeks and carries forward the new week', async () => {
  const f = fixture(game('FIRST', OPENING_WEEK + 1), game('NEW', next + 1, [-1000, -500, 1500]));
  f.entries.set('active', 'LIVE');
  f.entries.set('room:LIVE', { phase: 'flop', createdAt: next + 2 });
  const now = next + 120000;
  const plan = await f.run(now, preview(false));
  assert.equal(plan.end, next);
  assert.deepEqual(plan.payments.map(p => [p.fromName, p.toName, p.amount]), [['Varun', 'Ishita', 5000]]);
  const directive = confirm(plan.id, false);
  const [first, retry] = await Promise.all([f.run(now, directive), f.run(now, directive)]);
  assert.deepEqual(first, retry);
  const result = await f.run(now);
  assert.equal(result.history.length, 1);
  assert.equal(result.history[0].paidBy, 'Varun');
  assert.equal(result.monthly.start, next);
  assert.equal(result.monthly.totals.find(p => p.id === 'v').net, 1500);
  assert.equal(result.weekly[1].totals.find(p => p.id === 'v').net, -5000);
});

test('Sunday early closure skips Monday rollover and audited undo preserves the weekly boundary', async () => {
  const now = at('2026-12-13T23:00:00');
  const f = fixture(game('SUN', now - 120000, [-3000, 1000, 2000]));
  const plan = await f.run(now, preview(true));
  assert.deepEqual(plan.payments.map(p => [p.fromName, p.toName, p.amount]), [['Dunzo', 'Varun', 2000]]);
  const { settlement } = await f.run(now, confirm(plan.id, true));
  const end = settlement.end;
  f.entries.set('session:LATE', game('LATE', end + 1));
  const monday = await f.run(next + 1);
  assert.equal(monday.weekly[0].start, end);
  assert.equal(monday.weekly[0].gameCount, 1);
  assert.equal(monday.weekly[1].gameCount, 1);
  assert.equal(monday.weekly[0].end, at('2026-12-21T06:00:00'));
  await assert.rejects(f.run(next + 1, { type: 'undo', id: settlement.id }), /administrator/);
  await f.run(next + 1, { type: 'undo', id: settlement.id }, admin);
  assert.equal((await f.run(next + 1)).monthly.weeks.length, 2);
  assert.equal(f.entries.get('club-settlement:' + settlement.id).reversedBy, 'Dunzo');
  await assert.rejects(f.run(next + 1, confirm(plan.id, true)), { status: 409 });
});

test('a game crossing Monday blocks its old week until finalization and stays in that week', async () => {
  const f = fixture();
  f.entries.set('active', 'CROSS');
  f.entries.set('room:CROSS', { phase: 'turn', createdAt: next - 1000 });
  assert.match((await f.run(next, preview(true))).error, /unfinished/);
  assert.equal((await f.run(next)).weekly[1].pending, true);
  f.entries.delete('active');
  f.entries.set('session:CROSS', game('CROSS', next - 1000, undefined, next + 1000));
  assert.equal((await f.run(next + 1001, preview(false))).gameCount, 1);
  assert.equal((await f.run(next + 1001)).weekly[0].gameCount, 0);
});

test('new finalized games and rollover invalidate an include-current preview', async () => {
  const f = fixture(game('FIRST', OPENING_WEEK + 1));
  const plan = await f.run(next - 600000, preview(true));
  f.entries.set('session:EXTRA', game('EXTRA', next - 300000));
  await assert.rejects(f.run(next - 200000, confirm(plan.id, true)), { status: 409 });
  const fresh = await f.run(next - 200000, preview(true));
  await assert.rejects(f.run(next, confirm(fresh.id, true)), { status: 409 });
  assert.equal((await f.run(next)).history.length, 0);
});

test('midweek early closure keeps the next Monday boundary through year-end', () => {
  const wednesday = at('2026-12-30T20:00:00');
  const monday = at('2027-01-04T06:00:00');
  const history = [{ early: true, end: wednesday }];
  assert.deepEqual(accountingWeeks(monday, history).slice(-2), [
    { start: wednesday, end: monday }, { start: monday, end: at('2027-01-11T06:00:00') }
  ]);
});

test('a replacement with the same game code and balances invalidates a preview', async () => {
  const f = fixture(game('FIRST', OPENING_WEEK + 1));
  const plan = await f.run(next, preview(false));
  f.entries.set('session:FIRST', game('FIRST', OPENING_WEEK + 2));
  await assert.rejects(f.run(next, confirm(plan.id, false)), { status: 409 });
});

test('a disabled receiving account cannot silently route payment to Dunzo', async () => {
  const f = fixture(game('FIRST', OPENING_WEEK + 1, [3000, 0, -3000]));
  const store = {
    async get() {},
    async list({ prefix }) {
      const first = f.entries.get('session:FIRST');
      return prefix === 'session:' ? new Map([['session:FIRST', {
        ...first, players: first.players.filter(p => p.id !== 'i')
      }]]) : new Map();
    }
  };
  await assert.rejects(clubAccounting(store, [admin, member], member, preview(false), next), /Ishita account/);
});

test('sample leaderboard is staging-only, covers four weeks and reconciles separately', async () => {
  const { sampleClubAccounting } = await import('../lib/club-accounting-sample.mjs');
  for (const env of ['production', 'local', 'unexpected', undefined]) assert.equal(sampleClubAccounting(env), undefined);
  const sample = sampleClubAccounting('staging', OPENING_WEEK + 60000);
  assert.deepEqual(sample.weekly.map(w => w.current), [true, false, false, false]);
  assert.equal(sample.monthly.weeks.length, 4);
  assert.equal(sample.history.length, 0);
  assert.equal(sample.canUndo, false);
  for (const week of sample.weekly) {
    assert.ok(week.gameCount > 0);
    assert.equal(week.totals.reduce((sum, p) => sum + p.net, 0), 0);
    assert.ok(week.totals.every(p => p.id.startsWith('sample-')));
  }
  for (const [scope, preview] of Object.entries(sample.previews)) {
    assert.equal(preview.weeks.length, scope === 'current' ? 4 : 3);
    for (const entry of preview.totals) {
      const incoming = preview.payments.filter(p => p.to === entry.id).reduce((sum, p) => sum + p.amount, 0);
      const outgoing = preview.payments.filter(p => p.from === entry.id).reduce((sum, p) => sum + p.amount, 0);
      assert.equal(incoming - outgoing, entry.net);
    }
  }
});

test('versioned archives coalesce scans and preserve order across rollback and replacement', async () => {
  const { MemoryStorage } = await import('./memory-storage.mjs');
  const { TableService } = await import('../server/table-service.mjs');
  const { advanceArchiveRevision } = await import('../lib/archive-revision.mjs');
  const store = new MemoryStorage();
  let lists = 0;
  const list = store.list.bind(store);
  store.list = options => {
    if (options.prefix === 'session:') lists++;
    return list(options);
  };
  for (let i = 0; i < 257; i++) {
    const code = 'ARCH' + String(i).padStart(3, '0');
    await store.put('session:' + code, game(code, OPENING_WEEK + i));
  }
  await store.transaction(advanceArchiveRevision);
  const svc = new TableService(store);
  const [first, same] = await Promise.all([svc.history(), new TableService(store).history()]);
  assert.deepEqual(first, same);
  assert.equal(first.games[0].code, 'ARCH256');
  assert.equal(lists, 3, 'Concurrent cold reads share one paginated scan');
  const second = await svc.history({ cursor: first.nextCursor });
  assert.equal(second.games[0].code, 'ARCH236');
  assert.equal(lists, 3, 'Warm page navigation does not list storage again');
  await assert.rejects(store.transaction(async tx => {
    await tx.put('session:NEW', game('NEW', OPENING_WEEK + 90000));
    await advanceArchiveRevision(tx);
    throw new Error('rolled back');
  }), /rolled back/);
  assert.equal((await svc.history()).games[0].code, 'ARCH256');
  assert.equal(lists, 3);
  await store.transaction(async tx => {
    await tx.put('session:NEW', game('NEW', OPENING_WEEK + 90000));
    await advanceArchiveRevision(tx);
  });
  assert.equal((await svc.history()).games[0].code, 'NEW');
  assert.equal(lists, 6, 'A committed revision forces exactly one fresh scan');
});

test('accounting retries a warm archive if a table closes before the active-state capture', async () => {
  const { MemoryStorage } = await import('./memory-storage.mjs');
  const { advanceArchiveRevision } = await import('../lib/archive-revision.mjs');
  const store = new MemoryStorage(), now = next + 2000;
  await store.put('active', 'SIDE');
  await store.put('room:SIDE', {phase: 'flop', createdAt: next - 1000});
  await store.transaction(advanceArchiveRevision);
  const before = await clubAccounting(store, roster, member, {type:'read'}, now);
  assert.equal(before.weekly[1].pending, true);
  const transact = store.transaction.bind(store);
  let race = true;
  store.transaction = async work => {
    if (race) {
      race = false;
      await transact(async tx => {
        await tx.delete('active');
        await tx.put('session:SIDE', game('SIDE', next - 1000, undefined, next + 1000));
        await advanceArchiveRevision(tx);
      });
    }
    return transact(work);
  };
  const after = await clubAccounting(store, roster, member, {type:'read'}, now);
  assert.equal(after.weekly[1].pending, false);
  assert.equal(after.weekly[1].gameCount, 1);
  assert.equal(after.monthly.totals.find(row => row.id === 'v').net, -5000);
});
