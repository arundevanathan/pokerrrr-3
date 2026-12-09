import test from 'node:test';
import assert from 'node:assert/strict';
import { TableService, nextDeadline } from '../server/table-service.mjs';
import { commandEnvelope, parseCommand } from '../lib/protocol/poker.mjs';
import { pokerStarsExport } from '../lib/pokerstars-export.mjs';
class MemoryStorage {
  values = new Map();
  alarm = null;
  queue = Promise.resolve();
  async get(key) {
    return structuredClone(this.values.get(key));
  }
  async put(key, value) {
    this.values.set(key, structuredClone(value));
  }
  async list({
    prefix = '',
    limit = 1000,
    startAfter
  } = {}) {
    return new Map([...this.values].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter)).sort(([a], [b]) => a.localeCompare(b)).slice(0, limit).map(([k, v]) => [k, structuredClone(v)]));
  }
  async delete(key) {
    this.values.delete(key);
  }
  async getAlarm() { return this.alarm; }
  async setAlarm(at) {
    this.alarm = at;
  }
  async deleteAlarm() {
    this.alarm = null;
  }
  transaction(work) {
    const run = this.queue.then(async () => {
      const before = structuredClone(this.values),
        alarm = this.alarm;
      try {
        return await work(this);
      } catch (error) {
        this.values = before;
        this.alarm = alarm;
        throw error;
      }
    });
    this.queue = run.catch(() => { });
    return run;
  }
}
async function fixture(count = 2) {
  const storage = new MemoryStorage(),
    service = new TableService(storage),
    players = Array.from({
      length: count
    }, () => crypto.randomUUID());
  let {
    snapshot: room
  } = await service.execute(players[0], commandEnvelope({
    type: 'create',
    name: 'Host',
    rotation: 2,
    sb: 5,
    bb: 10,
    buyin: 1000,
    seats: 8
  }));
  for (let i = 1; i < count; i++) ({
    snapshot: room
  } = await service.execute(players[i], commandEnvelope({
    type: 'join',
    code: room.code,
    name: `Friend ${i}`,
    buyin: 1000
  })));
  const send = async (token, type, extra = {}, now) => {
    const current = await service.snapshot(token, room.code);
    return service.execute(token, commandEnvelope({
      type,
      code: room.code,
      ...extra
    }, current), now);
  };
  return {
    storage,
    service,
    players,
    code: room.code,
    send
  };
}
test('wire protocol rejects unknown actions, extra fields and missing concurrency guards', () => {
  assert.throws(() => parseCommand({
    type: 'create'
  }));
  assert.throws(() => parseCommand(commandEnvelope({
    type: 'steal',
    code: 'ABC234'
  })));
  assert.throws(() => parseCommand(commandEnvelope({
    type: 'leave',
    code: 'ABC234'
  })));
  assert.throws(() => parseCommand(commandEnvelope({
    type: 'create',
    name: 'Host',
    games: []
  })));
  assert.throws(() => parseCommand(commandEnvelope({
    type: 'create',
    name: 'Host',
    bb: 25
  })));
  assert.throws(() => parseCommand(commandEnvelope({
    type: 'create',
    name: 'Host',
    player: 'another-player'
  })));
  assert.throws(() => parseCommand(commandEnvelope({
    type: 'rebuy',
    code: 'ABC234',
    amount: 20
  })));
});
test('one active table is enforced under simultaneous creates, retry returns original acknowledgement', async () => {
  const service = new TableService(new MemoryStorage());
  const attempts = ['Host', 'Other'].map(name => ({token: crypto.randomUUID(), input: commandEnvelope({type: 'create', name})}));
  const results = await Promise.allSettled(attempts.map(({token, input}) => service.execute(token, input)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  // Either async digest may finish first; retry the actual winning command.
  const winner = results.findIndex(r => r.status === 'fulfilled');
  const {token, input} = attempts[winner], original = results[winner].value;
  const retry = await service.execute(token, input);
  assert.deepEqual(retry.ack, original.ack);
  assert.equal(retry.replayed, true);
  await assert.rejects(service.execute(token, {
    ...input,
    name: 'Changed'
  }), /different content/);
});
test('eight-player views exclude deck, other bearer IDs and hidden cards', async () => {
  const f = await fixture(8);
  await f.send(f.players[0], 'deal');
  for (const token of f.players) {
    const room = await f.service.snapshot(token, f.code);
    assert.equal(room.deck, undefined);
    assert.equal(room.players.find(p => p.id === token).cards.length, 2);
    for (const other of f.players.filter(p => p !== token)) assert.equal(JSON.stringify(room).includes(other), false);
    assert.ok(room.players.filter(p => p.id !== token).every(p => p.cards === undefined));
  }
  const watching = await f.service.snapshot(crypto.randomUUID(), f.code);
  assert.equal(watching.legal, null);
  assert.equal(watching.deck, undefined);
  assert.ok(watching.players.every(p => p.cards === undefined));
  for (const id of f.players) assert.ok(!JSON.stringify(watching).includes(id));
});
test('reload retry after lost response has one effect across coordinator restart', async () => {
  const f = await fixture(),
    token = f.players[0],
    room = await f.service.snapshot(token, f.code);
  const input = commandEnvelope({
    type: 'rebuy',
    code: f.code,
    amount: 300
  }, room);
  const first = await f.service.execute(token, input),
    restarted = new TableService(f.storage);
  const retry = await restarted.execute(token, input);
  assert.deepEqual(first.ack, retry.ack);
  const player = retry.snapshot.players.find(p => p.id === token);
  assert.equal(player.stack, 1300);
  assert.equal(player.buyins, 1300);
  await assert.rejects(restarted.execute(token, commandEnvelope({
    type: 'rebuy',
    code: f.code,
    amount: 300
  }, room)), /table changed/);
});
test('stale hand/version and unauthorized host operations cannot mutate state', async () => {
  const f = await fixture(),
    initial = await f.service.snapshot(f.players[0], f.code);
  await assert.rejects(f.send(f.players[1], 'pause'), /Only the host/);
  await f.send(f.players[1], 'deal');
  await assert.rejects(f.service.execute(f.players[0], commandEnvelope({
    type: 'deal',
    code: f.code
  }, initial)), /table changed/);
  const room = await f.service.snapshot(f.players[0], f.code);
  await assert.rejects(f.service.execute(f.players[0], {
    ...commandEnvelope({
      type: 'pause',
      code: f.code
    }, room),
    handId: 0
  }), /hand has changed/);
  assert.equal((await f.service.snapshot(f.players[0], f.code)).version, room.version);
});
test('a legal call survives unrelated table changes, but can only debit once', async () => {
  const f = await fixture(3);
  await f.send(f.players[0], 'deal');
  const {turn: actor} = await f.storage.get(`room:${f.code}`);
  const other = f.players.find(id => id !== actor);
  const before = await f.service.snapshot(actor, f.code);
  assert.ok(before.legal.call);
  const bet = commandEnvelope({type:'call',code:f.code},before);
  await f.send(other, 'rebuy', {amount:250});
  await f.send(other, 'ready');
  await f.send(other, 'end');
  const current = await f.service.snapshot(actor, f.code);
  assert.ok(current.version > before.version);
  assert.equal(current.bettingDecision, before.bettingDecision);
  const rival = commandEnvelope({type:'call',code:f.code},before);
  const results = await Promise.allSettled([
    f.service.execute(actor,bet), f.service.execute(actor,bet), f.service.execute(actor,rival)
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length,2);
  assert.equal(results.filter(result => result.value?.replayed).length,1);
  const rejected = results.find(result => result.status === 'rejected').reason;
  assert.equal(rejected.status,409);
  assert.notEqual(rejected.snapshot.bettingDecision,before.bettingDecision);
  assert.ok(!('deck' in rejected.snapshot));
  const after = await f.service.snapshot(actor,f.code);
  assert.equal(after.players.find(p=>p.id===actor).stack,before.players.find(p=>p.id===actor).stack-before.legal.call);
});
test('a decision expires at the deadline and cannot be reused on a later turn or hand', async () => {
  const f = await fixture(3);
  await f.send(f.players[0],'deal');
  const {turn: actor} = await f.storage.get(`room:${f.code}`);
  const before = await f.service.snapshot(actor,f.code);
  const bet = commandEnvelope({type:'call',code:f.code},before);
  await assert.rejects(f.service.execute(actor,bet,before.deadline),{status:409});
  await f.service.advance(before.deadline);
  for (let count=0;count<10;count++){
    const {phase, deadline} = await f.storage.get(`room:${f.code}`);
    if (phase === 'showdown') break;
    await f.service.advance(deadline);
  }
  const end = await f.storage.get(`room:${f.code}`);
  assert.equal(end.phase,'showdown');
  await f.service.advance(end.nextDealAt);
  await assert.rejects(f.service.execute(actor,bet,end.nextDealAt+1),{status:409});
});
test('alarms advance a disconnected table, persist hand history, respect payouts and recover exact state', async () => {
  const f = await fixture();
  const {
    snapshot: dealt
  } = await f.send(f.players[0], 'deal');
  const persisted = await f.storage.get(`room:${f.code}`);
  const restarted = new TableService(f.storage);
  const restoredView = await restarted.snapshot(f.players[0], f.code),
    originalView = await f.service.snapshot(f.players[0], f.code);
  delete restoredView.serverTime;
  delete originalView.serverTime;
  assert.deepEqual(restoredView, originalView);
  assert.equal(f.storage.alarm, persisted.deadline);
  await restarted.advance(persisted.deadline + 1);
  const room = await f.storage.get(`room:${f.code}`);
  assert.equal(room.phase, 'showdown');
  assert.equal(room.completed, 1);
  assert.equal(room.players.reduce((sum, p) => sum + p.stack, 0), 2000);
  assert.ok(await f.storage.get(`hand:${f.code}:0000000001`));
  const current = await restarted.snapshot(f.players[0], f.code);
  await assert.rejects(restarted.execute(f.players[0], commandEnvelope({
    type: 'deal',
    code: f.code
  }, current), room.payoutFinishedAt - 1), /payouts/);
  await restarted.advance(room.nextDealAt);
  const next = await f.storage.get(`room:${f.code}`);
  assert.equal(next.phase, 'preflop');
  assert.notEqual(next.handStartedAt, dealt.handStartedAt);
  assert.equal(nextDeadline(next), next.deadline);
});
test('closed session remains accessible after the next one starts, old payments do not cancel live alarms', async () => {
  const f = await fixture();
  await f.send(f.players[0], 'deal');
  const running = await f.storage.get(`room:${f.code}`);
  await f.service.advance(running.deadline + 1);
  await f.send(f.players[0], 'end', {}, (await f.storage.get(`room:${f.code}`)).payoutFinishedAt);
  const closed = await f.service.snapshot(f.players[0], f.code);
  const {
    snapshot: next
  } = await f.service.execute(f.players[0], commandEnvelope({
    type: 'create',
    name: 'Next week'
  }));
  await f.service.execute(f.players[1], commandEnvelope({
    type: 'join',
    code: next.code,
    name: 'Friend',
    buyin: 1000
  }));
  const lobby = await f.service.snapshot(f.players[0], next.code);
  await f.service.execute(f.players[0], commandEnvelope({
    type: 'deal',
    code: next.code
  }, lobby));
  const deadline = f.storage.alarm;
  const paid = commandEnvelope({
    type: 'paid',
    code: closed.code,
    index: 0
  }, closed);
  const first = await f.service.execute(f.players[0], paid),
    retry = await f.service.execute(f.players[0], paid);
  assert.equal(first.snapshot.settlements[0].paid, true);
  assert.equal(retry.snapshot.settlements[0].paid, true);
  assert.equal(f.storage.alarm, deadline);
  assert.equal((await f.service.snapshot(f.players[0], f.code)).phase, 'closed');
  const reopened = await f.service.execute(f.players[1], commandEnvelope({
    type: 'join',
    code: f.code,
    name: 'Friend'
  }));
  assert.equal(reopened.snapshot.phase, 'closed');
  assert.equal(reopened.snapshot.version, retry.snapshot.version);
  await assert.rejects(f.service.execute(crypto.randomUUID(), commandEnvelope({
    type: 'join',
    code: f.code,
    name: 'Stranger'
  })), /Only session participants/);
  assert.ok(await f.storage.get(`session:${f.code}`));
});
test('history archive survives beyond the live view cap', async () => {
  const f = await fixture();
  await f.send(f.players[0], 'pause');
  let now = Date.now();
  for (let hand = 1; hand <= 101; hand++) {
    await f.send(f.players[0], 'deal', {}, now);
    const raw = await f.storage.get(`room:${f.code}`);
    await f.send(raw.turn, 'fold', {}, now + 1);
    const finished = await f.storage.get(`room:${f.code}`);
    now = finished.payoutFinishedAt + 1;
  }
  const room = await f.service.snapshot(f.players[0], f.code);
  assert.equal(room.history.length, 100);
  assert.equal(room.completed, 101);
  assert.ok(await f.storage.get(`hand:${f.code}:0000000001`));
  assert.ok(await f.storage.get(`hand:${f.code}:0000000101`));
});
test('a failed receipt save rolls back chips, state version and alarm atomically', async () => {
  const f = await fixture(),
    token = f.players[0],
    before = await f.service.snapshot(token, f.code);
  const put = f.storage.put.bind(f.storage);
  f.storage.put = async (key, value) => {
    if (key.startsWith('command:')) throw new Error('simulated write failure');
    return put(key, value);
  };
  const input = commandEnvelope({
    type: 'rebuy',
    code: f.code,
    amount: 200
  }, before);
  await assert.rejects(f.service.execute(token, input), /write failure/);
  const unchanged = await f.service.snapshot(token, f.code);
  assert.equal(unchanged.version, before.version);
  assert.deepEqual(unchanged.players, before.players);
  f.storage.put = put;
  const accepted = await f.service.execute(token, input);
  assert.equal(accepted.snapshot.players.find(p => p.id === token).buyins, 1200);
});
test('concurrent claims for the same chosen seat have one winner and idempotent buy-in', async () => {
  const storage = new MemoryStorage(),
    service = new TableService(storage),
    host = crypto.randomUUID();
  const {
    snapshot: r
  } = await service.execute(host, commandEnvelope({
    type: 'create',
    name: 'Host',
    takeSeat: false
  }));
  assert.equal(r.players.length, 0);
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const claims = ids.map((id, i) => commandEnvelope({
    type: 'join',
    code: r.code,
    name: `Friend ${i}`,
    seat: 4,
    buyin: 1500
  }));
  const results = await Promise.allSettled(ids.map((id, i) => service.execute(id, claims[i])));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(results.find(r => r.status === 'rejected').reason.message, /seat is taken/);
  const winner = results.findIndex(r => r.status === 'fulfilled');
  await service.execute(ids[winner], claims[winner]);
  const saved = await storage.get(`room:${r.code}`);
  assert.equal(saved.players.length, 1);
  assert.equal(saved.players[0].buyins, 1500);
  assert.equal(saved.players[0].seat, 4);
});
test('termination and pending seat actions survive restart, alarm closes and archives once', async () => {
  const f = await fixture(3);
  await f.send(f.players[0], 'deal'); // A departure queued by a v3 client must still recover safely after upgrading.
  const legacy = await f.storage.get(`room:${f.code}`);
  legacy.players[0].pendingSeatAction = 'leave';
  await f.storage.put(`room:${f.code}`, legacy);
  await f.send(f.players[1], 'ready');
  const spectator = crypto.randomUUID();
  const r = await f.service.snapshot(spectator, f.code);
  const end = commandEnvelope({
    type: 'end',
    code: f.code
  }, r);
  await f.service.execute(spectator, end);
  const recovered = new TableService(f.storage);
  await recovered.execute(spectator, end);
  let saved = await f.storage.get(`room:${f.code}`);
  assert.equal(saved.terminationPending, true);
  assert.equal(saved.players[0].pendingSeatAction, 'leave');
  while (saved.phase !== 'showdown') {
    await recovered.advance(saved.phase === 'runout_vote' ? saved.runVote.deadline : saved.deadline);
    saved = await f.storage.get(`room:${f.code}`);
  }
  assert.equal(f.storage.alarm, saved.payoutFinishedAt);
  assert.equal(saved.players[0].left, false, 'Departure waits for payout');
  assert.equal(saved.players[1].away, true);
  await recovered.advance(saved.payoutFinishedAt);
  assert.equal(await f.storage.get('active'), f.code, 'Game remains active during Rabbit Hunt');
  saved = await f.storage.get(`room:${f.code}`);
  assert.equal(saved.players[0].left, true, 'Pending departure still completes after payout');
  const closesAt = Math.max(saved.payoutFinishedAt, saved.rabbitHunt.deadline);
  await new TableService(f.storage).advance(closesAt - 1);
  assert.equal(await f.storage.get('active'), f.code);
  await new TableService(f.storage).advance(closesAt);
  assert.equal(await f.storage.get('active'), undefined);
  const archived = await f.storage.get(`session:${f.code}`);
  assert.equal(archived.completed, 1);
  assert.equal(archived.players.reduce((n, p) => n + p.cashout - p.buyins, 0), 0);
  assert.ok(await f.storage.get(`hand:${f.code}:0000000001`));
  await recovered.advance(closesAt + 1);
  assert.deepEqual(await f.storage.get(`session:${f.code}`), archived);
});

test('completed hands archive starting stacks, private dealt cards and timestamped betting', async () => {
  const { storage, service, players, code, send } = await fixture(3);
  const startedAt = 10000;
  const opened = (await send(players[0], 'deal', {}, startedAt)).snapshot;
  const raw = await storage.get(`room:${code}`);
  assert.ok(!('handAudit' in opened), 'Player snapshots never include the private audit');
  assert.deepEqual(raw.handAudit.players.map(player => player.startingStack), [1000, 1000, 1000]);
  assert.deepEqual(raw.handAudit.players.map(player => player.seat), [0, 1, 2]);
  assert.equal(raw.handAudit.startedAt, startedAt);
  assert.deepEqual(raw.handAudit.blinds.map(blind => blind.amount), [5, 10]);
  assert.deepEqual(raw.handAudit.blinds.map(blind => blind.at), [startedAt, startedAt]);
  for (const player of raw.handAudit.players) {
    assert.deepEqual(player.holeCards, raw.players.find(seat => seat.id === player.playerId).cards);
  }

  const east = raw.turn;
  const firstAt = startedAt + raw.dealDuration + 1;
  const first = (await send(east, 'fold', {}, firstAt)).snapshot;
  assert.ok(!('handAudit' in first));
  const next = (await storage.get(`room:${code}`)).turn;
  const final = (await send(next, 'fold', {}, firstAt + 1)).snapshot;
  assert.equal(final.phase, 'showdown');
  assert.ok(!('audit' in final.history[0]));
  assert.ok(!('handAudit' in await service.snapshot(players[1], code)));
  const saved = await storage.get(`hand:${code}:0000000001`);
  assert.deepEqual(saved.audit.players, raw.handAudit.players, 'Folded cards survive in the server archive');
  assert.deepEqual(saved.audit.actions.map(({ playerId, type, street, at, chipsAdded, timedOut }) =>
    [playerId, type, street, at, chipsAdded, timedOut]), [
    [east, 'fold', 'preflop', firstAt, 0, false],
    [next, 'fold', 'preflop', firstAt + 1, 0, false]
  ]);
});

test('empty closed games stay out of history, while a seated zero-hand game remains', async () => {
  const { storage, service, players, code, send } = await fixture(1);
  const host = players[0];
  await send(host, 'end');
  assert.ok(await storage.get(`session:${code}`));

  const { snapshot } = await service.execute(host, commandEnvelope({
    type: 'create', name: 'Host', rotation: 2, sb: 5, bb: 10, buyin: 1000, seats: 8, takeSeat: false
  }));
  await service.execute(host, commandEnvelope({ type: 'end', code: snapshot.code }, snapshot));
  assert.equal(await storage.get(`session:${snapshot.code}`), undefined);
  await storage.put(`session:${snapshot.code}`, { code: snapshot.code, closedAt: Date.now(), completed: 0, players: [] });
  const history = await service.history();
  assert.deepEqual(history.games.map(game => game.code), [code]);
});

test('hand data selects all completed club games by checkbox or India date', async () => {
  const storage = new MemoryStorage();
  const service = new TableService(storage);
  const closedAt = Date.parse('2026-11-19T18:30:00Z'); // Midnight in India on November 20.
  await storage.put('session:ABC234', { code: 'ABC234', closedAt, completed: 129, players: [{ id: 'viewer' }] });
  await storage.put('session:BCD234', { code: 'BCD234', closedAt, completed: 1, players: [{ id: 'other' }] });
  for (let number = 1; number <= 129; number++) {
    await storage.put(`hand:ABC234:${String(number).padStart(10, '0')}`, { number });
  }
  const selected = await service.handData({ codes: ['ABC234', 'ABC234'] }, 'viewer');
  assert.equal(selected.length, 1);
  assert.equal(selected[0].hands.at(-1).number, 129);
  const all = await service.handData({ codes: ['ABC234', 'BCD234'] });
  assert.equal(all.length, 2);
  assert.deepEqual((await service.handData({ from: '2026-11-20', to: '2026-11-20' })).map(a => a.code).sort(), ['ABC234', 'BCD234']);
  assert.deepEqual(await service.handData({ from: '2026-11-19', to: '2026-11-19' }, 'viewer'), []);
  await assert.rejects(service.handData({ codes: ['CDE234'] }), /unavailable/i);
  await assert.rejects(service.handData({ codes: ['ABC234'], from: '2026-11-20' }, 'viewer'), /valid games/i);
});

test('game and date selection omit sat-out hands and use archived room blinds', async () => {
  const storage = new MemoryStorage(), service = new TableService(storage);
  const when = Date.parse('2026-11-20T10:00:00Z'), code = 'ABC234';
  const players = [{playerId:'hero',name:'Hero',seat:0,startingStack:100,holeCards:[0,1]}, {playerId:'other',name:'Other',seat:1,startingStack:100,holeCards:[13,14]}];
  const hand = {number:1,game:'NLH',board:[],pot:20,runCount:1,showdown:[],result:[{id:'hero',name:'Hero',wonAmount:20}],
    audit:{startedAt:when,dealerSeat:0,players,blinds:[{type:'small_blind',playerId:'hero',amount:5},{type:'big_blind',playerId:'other',amount:10}],
      actions:[{playerId:'hero',type:'call',street:'preflop',chipsAdded:5,streetTotal:10},{playerId:'other',type:'fold',street:'preflop',chipsAdded:0,streetTotal:10}]}};
  await storage.put(`session:${code}`, {code,closedAt:when,completed:2,players:[]});
  await storage.put(`room:${code}`, {settings:{sb:5,bb:10}});
  await storage.put(`hand:${code}:0000000001`, hand);
  await storage.put(`hand:${code}:0000000002`, {...hand,number:2,audit:{...hand.audit,players:[players[1],{...players[0],playerId:'third'}]}});
  for (const selection of [{codes:[code]},{from:'2026-11-20',to:'2026-11-20'}]) {
    const result = pokerStarsExport(await service.handData(selection), 'hero');
    assert.equal(result.omitted, 1); assert.deepEqual(result.skipped, []); assert.match(result.text, /Dealt to Hero/);
  }
});

test('alarm scheduling skips unchanged deadlines but re-arms consumed alarms', async () => {
  const { scheduleAlarm } = await import('../server/table-service.mjs');
  const storage = new MemoryStorage();
  let writes = 0;
  const set = storage.setAlarm.bind(storage), remove = storage.deleteAlarm.bind(storage);
  storage.setAlarm = async at => { writes++; return set(at); };
  storage.deleteAlarm = async () => { writes++; return remove(); };
  await scheduleAlarm(storage, null);
  await scheduleAlarm(storage, 10000);
  for (let i = 0; i < 100; i++) await scheduleAlarm(storage, 10000);
  assert.equal(writes, 1);
  await scheduleAlarm(storage, 9000);
  assert.equal(storage.alarm, 9000, 'Earlier reaction/presence deadlines replace the poker alarm');
  storage.alarm = null; // Runtime consumes an alarm before invoking the handler.
  await scheduleAlarm(storage, 9000);
  assert.equal(writes, 3, 'A consumed alarm must be re-armed despite the same deadline');
  await scheduleAlarm(storage, null);
  await scheduleAlarm(storage, null);
  assert.equal(writes, 4);
});

test('saving ordinary actions preserves active pointer without rewriting it', async () => {
  const { storage, service } = await fixture();
  const code = await storage.get('active');
  const previous = await storage.get(`room:${code}`);
  const put = storage.put.bind(storage);
  let pointerWrites = 0;
  storage.put = async (key, value) => { if (key === 'active') pointerWrites++; return put(key, value); };
  await storage.transaction(tx => service.save(tx, previous, structuredClone(previous)));
  assert.equal(pointerWrites, 0);
  assert.equal(await storage.get('active'), code);
  await storage.delete('active');
  await storage.transaction(tx => service.save(tx, previous, structuredClone(previous)));
  assert.equal(pointerWrites, 1, 'Missing pointer is restored atomically');
});

test('extra time adds 15s to the current deadline, re-arms the alarm, and is capped per player across hands', async () => {
  const f = await fixture();
  const now = Date.now();
  await f.send(f.players[0], 'deal', {}, now);
  const opening = await Promise.all(f.players.map(id => f.service.snapshot(id, f.code)));
  const actor = opening.findIndex(room => room.legal);
  const me = f.players[actor], other = f.players[1 - actor];
  assert.equal(opening[actor].extraTimeLeft, 3);
  await assert.rejects(f.send(other, 'extend_turn', {}, now + 1), /betting decision required/);
  let current = opening[actor];
  for (let spent = 1; spent <= 3; spent++) {
    const input = commandEnvelope({ type: 'extend_turn', code: f.code }, current);
    const oldDeadline = current.deadline;
    const replies = await Promise.all([f.service.execute(me, input, now + spent), f.service.execute(me, input, now + spent)]);
    const { snapshot } = replies.find(r => !r.replayed);
    assert.equal(replies.filter(r => r.replayed).length, 1);
    assert.equal(snapshot.extraTimeLeft, 3 - spent);
    assert.equal(snapshot.deadline, oldDeadline + 15000);
    assert.equal(snapshot.turnExtraMs, spent * 15000);
    assert.equal(snapshot.actionSeq, current.actionSeq);
    assert.deepEqual(snapshot.legal, current.legal);
    assert.equal(await f.storage.getAlarm(), snapshot.deadline);
    await assert.rejects(f.service.execute(me, { ...input, commandId: crypto.randomUUID() }, now + spent), /betting decision has changed/);
    current = snapshot;
  }
  await assert.rejects(f.send(me, 'extend_turn', {}, now + 5), /used all three/);
  const observer = await f.service.snapshot(other, f.code);
  assert.equal(observer.extraTimeLeft, 3);
  assert.equal(observer.deadline, current.deadline);
  assert.equal(observer.players.some(p => Object.hasOwn(p, 'extraTimeUsed')), false);
  await f.service.advance(opening[actor].deadline);
  assert.equal((await f.service.snapshot(me, f.code)).turn, me);
  await f.send(me, 'fold', {}, opening[actor].deadline + 1);
  const finished = await f.service.snapshot(me, f.code);
  await f.send(f.players[0], 'deal', {}, finished.payoutFinishedAt + 1);
  const next = await new TableService(f.storage).snapshot(me, f.code);
  assert.equal(next.extraTimeLeft, 0);
  assert.equal(next.turnExtraMs, 0);
  assert.equal((await f.service.snapshot(other, f.code)).extraTimeLeft, 3);
});
test('a late or stale time extension cannot spend a credit on a later decision', async () => {
  const f = await fixture();
  const now = Date.now();
  await f.send(f.players[0], 'deal', {}, now);
  const actor = (await f.service.snapshot(f.players[0], f.code)).legal ? f.players[0] : f.players[1];
  const room = await f.service.snapshot(actor, f.code);
  const late = commandEnvelope({ type: 'extend_turn', code: f.code }, room);
  await assert.rejects(f.service.execute(actor, late, room.deadline), /betting decision has changed/);
  assert.equal((await f.service.snapshot(actor, f.code)).extraTimeLeft, 3);
  await f.send(actor, room.legal.call ? 'call' : 'check', {}, room.deadline - 1);
  await assert.rejects(f.service.execute(actor, late, room.deadline + 1), /betting decision has changed/);
  assert.equal((await f.service.snapshot(actor, f.code)).extraTimeLeft, 3);
});
test('all eligible players can vote on the same displayed runout prompt', async () => {
  const { storage, service, players, code, send } = await fixture();
  await send(players[0], 'deal');
  let r = await storage.get(`room:${code}`);
  const first = r.turn;
  const legal = (await service.snapshot(first, code)).legal;
  await send(first, 'raise', { amount: legal.max });
  r = await storage.get(`room:${code}`);
  await send(r.turn, 'call');
  r = await storage.get(`room:${code}`);
  assert.equal(r.phase, 'runout_vote');
  const envelopes = await Promise.all(players.map(async player => commandEnvelope(
    { type: 'runout_vote', code, choice: 2 }, await service.snapshot(player, code))));
  assert.equal(envelopes[0].version, envelopes[1].version);
  const [firstVote, secondVote] = await Promise.all(players.map((player, i) =>
    service.execute(player, envelopes[i], r.runVote.opensAt + 20)));
  assert.ok(secondVote.ack.version > firstVote.ack.version);
  const replay = await service.execute(players[0], envelopes[0], r.runVote.opensAt + 30);
  assert.equal(replay.replayed, true);
  const olderOwnVote = {...envelopes[0], commandId: crypto.randomUUID(), choice: 1};
  await assert.rejects(service.execute(players[0], olderOwnVote, r.runVote.opensAt + 30), {status:409});
  const wrongHand = {...envelopes[0], commandId: crypto.randomUUID(), handId: 0};
  await assert.rejects(service.execute(players[0], wrongHand, r.runVote.opensAt + 30), {status:409});
  const current = await service.snapshot(players[0], code);
  assert.equal('updatedVersion' in current.runVote.voters[0], false);
  const lateVote = commandEnvelope({type:'runout_vote', code, choice:1}, current);
  await assert.rejects(service.execute(players[0], lateVote, r.runVote.deadline), /vote is closed/);
  await service.advance(r.runVote.deadline);
  assert.equal((await storage.get(`room:${code}`)).runCount, 2);
});

test('only game-changing advances request a state broadcast', async () => {
  const { storage, service, players, code, send } = await fixture();
  assert.equal(await service.advance(), null);
  await send(players[0], 'deal');
  const before = await storage.get(`room:${code}`);
  assert.equal(await service.advance(before.deadline - 1), null);
  assert.equal((await storage.get(`room:${code}`)).version, before.version);
  assert.equal(await service.advance(before.deadline), code);
  assert.ok((await storage.get(`room:${code}`)).version > before.version);
});

test('compact snapshots carry two hands; history is authorized and cursor-paged', async () => {
  const {storage, service, players, code} = await fixture();
  const raw = await storage.get(`room:${code}`);
  raw.history = Array.from({length:30}, (_, index) => ({number:30-index, board:[], result:[], showdown:[]}));
  await storage.put(`room:${code}`, raw);
  const ordinary = await service.snapshot(players[0], code);
  const compact = await service.snapshot(players[0], code, true);
  assert.equal(ordinary.history.length, 30);
  assert.equal(compact.historyCount, 30);
  assert.deepEqual(compact.history.map(h => h.number), [30,29]);
  const earlier = await service.tableHands(players[0], code, 29);
  assert.equal(earlier.hands.length, 20);
  assert.equal(earlier.nextBefore, 9);
  const last = await service.tableHands(players[0], code, earlier.nextBefore);
  assert.equal(last.hands.length, 8);
  assert.equal(last.nextBefore, null);
  assert.deepEqual([...compact.history, ...earlier.hands, ...last.hands].map(h=>h.number), ordinary.history.map(h=>h.number));
});
