import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, command, startHand, act, legal, tick, view } from '../lib/poker.mjs';
import { commandEnvelope } from '../lib/protocol/poker.mjs';
import { TableService, nextDeadline } from '../server/table-service.mjs';
import { MemoryStorage } from './memory-storage.mjs';
const ids = Array.from({length: 3}, () => crypto.randomUUID());
function fixture(game = 'NLH') {
  const room = newRoom('ABC234', ids[0], { name: 'Alice', games: [game], buyin: 1000, sb: 5, bb: 10 }, 10000);
  command(room, ids[1], { type: 'join', name: 'Bob', buyin: 1000 }, 10000); return room;
}
for (const game of ['NLH', 'PLO4', 'PLO5']) test(`${game}: all-in departure waits through both runs and payouts; cancel, retry, rejoin reconcile`, () => {
  const r = fixture(game); startHand(r, 11000); r.paused = true;
  const player = r.players[0];
  command(r, player.id, { type: 'stand_up' }, 11001);
  command(r, player.id, { type: 'stand_up' }, 11002);
  command(r, player.id, { type: 'cancel_stand_up' }, 11003);
  assert.equal(player.pendingSeatAction, null);
  command(r, player.id, { type: 'stand_up' }, 11004);
  assert.throws(() => command(r, player.id, { type: 'join', buyin: 1000 }), /pending/);
  for (let i = 0; i < 50 && r.phase !== 'runout_vote'; i++) {
    const l = legal(r, r.turn); act(r, r.turn, l.canRaise ? 'raise' : l.call ? 'call' : 'check', l.max, 12000 + i);
  }
  assert.equal(r.phase, 'runout_vote');
  for (const voter of r.runVote.voters) command(r, voter.id, { type: 'runout_vote', choice: 2 }, r.runVote.opensAt);
  tick(r, r.runVote.deadline);
  assert.equal(r.runCount, 2); assert.equal(player.left, false); assert.equal(player.cashout, 0);
  assert.equal(nextDeadline(r), r.payoutFinishedAt);
  tick(r, r.payoutFinishedAt - 1); assert.equal(player.left, false);
  const expected = player.stack;
  tick(r, r.payoutFinishedAt); assert.equal(player.left, true); assert.equal(player.cashout, expected); assert.equal(player.stack, 0);
  tick(r, r.payoutFinishedAt + 1); assert.equal(player.cashout, expected);
  const reentry = expected || 1000;
  command(r, player.id, { type: 'join', seat: 4, buyin: reentry }, r.payoutFinishedAt + 2);
  assert.equal(player.buyins, 1000 + reentry); assert.equal(player.cashout, expected); assert.equal(player.stack, reentry); assert.equal(player.inHand, false);
  assert.equal(r.players.reduce((s, p) => s + p.stack + p.cashout - p.buyins, 0), 0);
});
test('Away preserves current turn and deadline, excludes future hands, return restores eligibility', () => {
  const r = fixture(); startHand(r, 11000); const actor = r.turn, deadline = r.deadline;
  command(r, actor, { type: 'set_away', away: true }, 11001);
  assert.equal(r.turn, actor); assert.equal(r.deadline, deadline);
  assert.equal(r.players.find(p => p.id === actor).inHand, true);
  act(r, actor, 'fold', 0, 11002);
  tick(r, r.payoutFinishedAt); assert.equal(r.nextDealAt, null);
  command(r, actor, { type: 'set_away', away: false }, r.payoutFinishedAt + 1);
  tick(r, r.payoutFinishedAt + 1);
  assert.equal(r.nextDealAt, null, 'Returning does not skip the open Rabbit Hunt window');
  tick(r, r.rabbitHunt.deadline - 1);
  assert.equal(r.nextDealAt, null);
  tick(r, r.rabbitHunt.deadline);
  assert.equal(r.rabbitHunt.expiredAt, r.rabbitHunt.deadline);
  assert.ok(r.nextDealAt > r.rabbitHunt.deadline, 'Auto-deal countdown resumes after Rabbit Hunt');
  tick(r, r.nextDealAt);
  assert.equal(r.phase, 'preflop');
  assert.equal(r.players.find(p => p.id === actor).inHand, true);
});
test('cash-out, ledger, receipt and termination are atomic and idempotent across restart', async () => {
  const storage = new MemoryStorage(), service = new TableService(storage);
  let result = await service.execute(ids[0], commandEnvelope({ type: 'create', name: 'Alice', buyin: 1000 }), 10000);
  const code = result.snapshot.code;
  const stand = commandEnvelope({ type: 'stand_up', code }, result.snapshot);
  result = await service.execute(ids[0], stand, 10001);
  await new TableService(storage).execute(ids[0], stand, 10002);
  let ledger = [...(await storage.list({ prefix: `accounting:${code}:` })).values()].filter(v => v?.kind);
  assert.deepEqual(ledger.map(e => [e.kind, e.amount]), [['buy_in', 1000], ['cash_out', 1000]]);
  assert.equal(result.snapshot.players[0].left, true);
  const join = commandEnvelope({ type: 'join', code, seat: 3, name: 'Alice', buyin: 1000 });
  result = await service.execute(ids[0], join, 10003);
  const replay = await new TableService(storage).execute(ids[0], join, 10003);
  assert.equal(replay.replayed, true);
  assert.equal(replay.snapshot.players[0].buyins, 1000);
  assert.equal(replay.snapshot.players[0].cashout, 0);
  const end = commandEnvelope({ type: 'end', code }, result.snapshot);
  await service.execute(ids[0], end, 10004); await new TableService(storage).execute(ids[0], end, 10005);
  ledger = [...(await storage.list({ prefix: `accounting:${code}:` })).values()].filter(v => v?.kind);
  assert.equal(ledger.filter(e => e.kind === 'cash_out').reduce((s, e) => s + e.amount, 0), 2000);
  const archive = await storage.get(`session:${code}`);
  assert.equal(archive.players[0].buyins, 1000); assert.equal(archive.players[0].cashout, 1000);
});
test('stand-up observer has no opponent hole cards and zero chips still releases a seat', () => {
  const r = fixture(); command(r, ids[0], { type: 'stand_up' }, 11000);
  command(r, ids[2], { type: 'join', seat: 0, name: 'Charlie', buyin: 1000 }, 11001);
  startHand(r, 12000);
  const observer = view(r, ids[0], 12001, true);
  assert.ok(observer.players.filter(p => !p.left).every(p => p.cards === undefined));
  const busted = fixture(); busted.players[0].stack = 0; busted.players[1].stack = 2000;
  command(busted, ids[0], { type: 'stand_up' }, 11000);
  assert.equal(busted.players[0].left, true); assert.equal(busted.players[0].cashout, 0);
  command(busted, ids[0], { type: 'join', buyin: 500 });
  assert.equal(view(busted, ids[0]).players[0].buyins, 1500);
});

test('another player sitting out during payouts cannot flush a pending departure early', () => {
  const r = fixture(); startHand(r, 11000);
  command(r, ids[0], { type: 'stand_up' }, 11001);
  act(r, r.turn, 'fold', 0, 11002);
  const waiting = r.players.find(p => p.id === ids[0]);
  command(r, ids[1], { type: 'ready' }, r.payoutFinishedAt - 1);
  assert.equal(waiting.left, false); assert.equal(waiting.cashout, 0);
  tick(r, r.payoutFinishedAt); assert.equal(waiting.left, true);
});

test('uncalled return, accounting entry and receipt survive restart without double credit', async () => {
  const storage = new MemoryStorage(); let service = new TableService(storage);
  let result = await service.execute(ids[0], commandEnvelope({type:'create',name:'Alice',games:['NLH'],buyin:1000,bb:10}), 10000);
  const code = result.snapshot.code;
  await service.execute(ids[1], commandEnvelope({type:'join',code,name:'Bob',buyin:20}), 10001);
  let snapshot = await service.snapshot(ids[0], code);
  result = await service.execute(ids[0], commandEnvelope({type:'deal',code}, snapshot), 10002);
  snapshot = result.snapshot;
  result = await service.execute(ids[0], commandEnvelope({type:'raise',code,amount:1000}, snapshot), 10003);
  snapshot = await service.snapshot(ids[1], code);
  const call = commandEnvelope({type:'call',code}, snapshot);
  await service.execute(ids[1], call, 10004);
  service = new TableService(storage);
  const retry = await service.execute(ids[1], call, 10005);
  assert.equal(retry.replayed, true);
  const room = await storage.get(`room:${code}`);
  assert.equal(room.phase, 'runout_vote'); assert.equal(room.players[0].stack, 980);
  assert.equal(room.uncalledReturns.length, 1);
  const ledger = [...(await storage.list({prefix:`accounting:${code}:`})).values()].filter(e => e.kind === 'uncalled_return');
  assert.equal(ledger.length, 1); assert.equal(ledger[0].amount, 980);
});

test('session timer starts on the first deal, extends from its deadline and finishes the current hand', () => {
  const r = fixture();
  r.settings.sessionMinutes = 30;
  assert.equal(nextDeadline(r), null);
  startHand(r, 11000);
  const original = 11000 + 30 * 60000;
  assert.equal(r.sessionEndsAt, original);
  command(r, ids[1], {type:'extend_session', minutes:15}, 11002);
  assert.equal(r.sessionEndsAt, original + 15 * 60000);
  r.deadline = r.sessionEndsAt + 1000;
  assert.equal(nextDeadline(r), r.sessionEndsAt);
  tick(r, r.sessionEndsAt);
  assert.equal(r.terminationPending, true);
  assert.equal(r.phase, 'preflop');
  act(r, r.turn, 'fold', 0, r.deadline);
  assert.equal(nextDeadline(r), r.payoutFinishedAt);
  tick(r, r.payoutFinishedAt);
  assert.equal(r.phase, 'showdown', 'Session closure waits for the open Rabbit Hunt window');
  tick(r, r.rabbitHunt.deadline - 1);
  assert.equal(r.phase, 'showdown');
  tick(r, r.rabbitHunt.deadline);
  assert.equal(r.phase, 'closed');
  assert.equal(r.nextDealAt, null, 'An expired session must not deal another hand');
  assert.equal(r.players.reduce((total,p) => total + p.cashout,0), 2000);
  tick(r, r.rabbitHunt.deadline + 1);
  assert.equal(r.players.reduce((total,p) => total + p.cashout,0), 2000, 'Closure never pays twice');
});

test('two missed decisions across hands sit the player out regardless of presence', () => {
  for (const initialOnline of [false,true]) for (const reconnected of [false,true]) {
    const r = fixture();
    const first = r.players[0], other = r.players[1];
    startHand(r, 11000);
    assert.equal(r.turn, first.id);
    tick(r, r.deadline, true, new Set(initialOnline ? ids : [other.id]));
    assert.equal(first.disconnectedTimeouts, 1);
    assert.equal(r.phase, 'showdown');
    startHand(r, r.payoutFinishedAt + 1);
    if (r.turn !== first.id) act(r, r.turn, 'call', 0, r.deadline - 1);
    assert.equal(r.turn, first.id);
    tick(r, r.deadline, true, new Set(reconnected ? [first.id, other.id] : [other.id]));
    assert.equal(first.disconnectedTimeouts, 2);
    assert.equal(first.pendingSeatAction || null, 'sit_out');
    if (r.phase !== 'showdown') act(r, r.turn, 'fold', 0, r.deadline - 1);
    assert.equal(first.sittingOut, true);
    assert.equal(first.sitOutReason, initialOnline || reconnected ? 'automatic_inactivity' : 'automatic_disconnection');
    const restored = structuredClone(r);
    assert.throws(() => command(restored, first.id, {type:'set_away', away:false}), /Resume Playing/);
    assert.throws(() => command(restored, first.id, {type:'ready'}), /Resume Playing/);
    command(restored, first.id, {type:'resume_playing'});
    assert.equal(restored.players[0].disconnectedTimeouts, 0);
  }
});

test('an already sitting-out player can leave during another hand and must re-enter at the cash-out amount', () => {
  const r = fixture();
  command(r, ids[2], {type:'join', name:'Charlie', buyin:800}, 10001);
  command(r, ids[0], {type:'ready'}, 10002);
  startHand(r, 11000);
  const actor = r.turn;
  command(r, ids[0], {type:'stand_up'}, 11001);
  assert.equal(r.players[0].left, true);
  assert.equal(r.players[0].cashout, 1000);
  assert.equal(r.turn, actor);
  assert.throws(() => command(r, ids[0], {type:'join', buyin:800}, 11002), /exactly 1000/);
  command(r, ids[0], {type:'join', buyin:1000}, 11003);
  assert.equal(r.players[0].stack, 1000);
  assert.equal(r.players[0].inHand, false);
});

test('a signed-in spectator can extend a running game once per command', async () => {
  const service = new TableService(new MemoryStorage());
  let {snapshot} = await service.execute(ids[0], commandEnvelope({type:'create', name:'Alice', sessionMinutes:30}), 10000);
  const {code} = snapshot;
  await service.execute(ids[1], commandEnvelope({type:'join', name:'Bob', code}), 10001);
  snapshot = await service.snapshot(ids[0], code);
  ({snapshot} = await service.execute(ids[0], commandEnvelope({type:'deal',code},snapshot), 11000));
  const original = snapshot.sessionEndsAt;
  const watcher = await service.snapshot(ids[2], code);
  assert.ok(!watcher.players.some(player => player.id === ids[2]));
  const request = commandEnvelope({type:'extend_session', code, minutes:30},watcher);
  const accepted = await service.execute(ids[2], request, 11001);
  const replay = await service.execute(ids[2], request, 11002);
  assert.equal(accepted.snapshot.sessionEndsAt, original + 30 * 60000);
  assert.equal(replay.snapshot.sessionEndsAt, accepted.snapshot.sessionEndsAt);
  assert.equal(replay.replayed, true);
  await assert.rejects(
    service.execute(ids[2], commandEnvelope({type:'extend_session', code, minutes:15},watcher), accepted.snapshot.sessionEndsAt),
    /No running session timer/
  );
});

test('offline busted seats stand up after two further payouts, with reconnect and reload protection', () => {
  const room = fixture();
  const busted = room.players[0];
  busted.stack = 0;
  room.paused = true;
  room.phase = 'showdown';
  room.payoutFinishedAt = 12000;
  room.completed = 4;
  const offline = new Set([ids[1]]);
  const online = new Set(ids);
  tick(room, 12000, false, offline);
  assert.equal(busted.bustedOfflineSinceHand, 4);
  assert.equal(nextDeadline(room), null);

  room.completed++;
  room.payoutFinishedAt += 1000;
  tick(room, 13000, false, offline);
  assert.equal(busted.left, false);
  tick(room, 13001, false, online);
  assert.equal(busted.bustedOfflineSinceHand, undefined);
  tick(room, 13002, false, offline);
  assert.equal(busted.bustedOfflineSinceHand, 5);

  room.completed += 2;
  room.payoutFinishedAt = 15000;
  assert.equal(nextDeadline(room), 15000);
  tick(room, 14999, false, offline);
  assert.equal(busted.left, false);
  const saved = structuredClone(room);
  command(saved, busted.id, { type: 'rebuy', amount: 500 }, 14999);
  tick(saved, 15000, false, offline);
  assert.equal(saved.players[0].left, false);
  assert.equal(saved.players[0].bustedOfflineSinceHand, undefined);
  tick(room, 15000, false, offline);
  assert.equal(busted.left, true);
  assert.equal(busted.cashout, 0);
  assert.equal(busted.buyins, 1000);
  tick(room, 15001, false, offline);
  assert.equal(busted.left, true);
});

test('a seated non-host can deal the first hand while observers and later manual deals keep their permissions', () => {
  const room = fixture();
  assert.throws(() => command(room, ids[2], { type: 'deal' }, 11000), /Join the table/);
  command(room, ids[1], { type: 'deal' }, 11000);
  assert.equal(room.phase, 'preflop');
  const turn = room.turn;
  act(room, turn, 'fold', 0, 11001);
  assert.equal(room.phase, 'showdown');
  assert.throws(() => command(room, ids[1], { type: 'deal' }, room.payoutFinishedAt), /host/);
});

test('the cap applies to fresh chips, never to a returning stack, including legacy rooms', () => {
  const room = fixture();
  room.settings.maxBuyin = 100000000;
  assert.throws(() => command(room, ids[2], { type: 'join', name: 'Charlie', buyin: 1001 }), /Starting chips/);
  assert.throws(() => command(room, ids[0], { type: 'rebuy', amount: 1001 }), /Reload/);
  for (let i = 0; i < 2; i++) command(room, ids[0], { type: 'rebuy', amount: 1000 });
  assert.equal(room.players[0].stack, 3000);
  command(room, ids[0], { type: 'stand_up' });
  assert.equal(view(room, ids[0]).players[0].reentryBuyin, 3000);
  command(room, ids[0], { type: 'join' });
  assert.equal(room.players[0].stack, 3000);
  assert.equal(room.players[0].cashout, 3000);
  assert.equal(view(room, ids[0]).players[0].buyins, 3000);
});

test('same-game returns preserve winnings, count only fresh chips and use the latest cash-out', () => {
  const room = newRoom('ABC234', ids[0], { name: 'Alice', bb: 50, buyin: 2500 });
  command(room, ids[1], { type: 'join', name: 'Bob', buyin: 5000 });
  room.players[0].stack = 7350;
  room.players[1].stack = 150;
  const balances = () => {
    const { buyins, stack, cashout, net } = view(room, ids[1]).players[0];
    return [buyins, stack, cashout, net];
  };
  command(room, ids[0], { type: 'stand_up' });
  assert.deepEqual(balances(), [2500, 0, 7350, 4850]);
  assert.equal(view(room, ids[0]).players[0].reentryBuyin, 7350);
  for (const buyin of [5000, 7349, 7351]) {
    assert.throws(() => command(room, ids[0], { type: 'join', seat: 5, buyin }), /exactly 7350/);
  }
  command(room, ids[0], { type: 'join', seat: 5, buyin: 7350 });
  assert.deepEqual(balances(), [2500, 7350, 0, 4850]);
  command(room, ids[0], { type: 'rebuy', amount: 500 });
  command(room, ids[0], { type: 'stand_up' });
  assert.deepEqual(balances(), [3000, 0, 7850, 4850]);
  command(room, ids[0], { type: 'join', seat: 0, buyin: 7850 });
  assert.deepEqual(balances(), [3000, 7850, 0, 4850]);
  command(room, ids[0], { type: 'end' });
  assert.deepEqual(balances(), [3000, 0, 7850, 4850]);
});

test('a positive short stack must return intact even below the normal minimum', () => {
  const room = fixture();
  room.players[0].stack = 7;
  room.players[1].stack = 1993;
  command(room, ids[0], { type: 'stand_up' });
  assert.throws(() => command(room, ids[0], { type: 'join', buyin: 20 }), /exactly 7/);
  command(room, ids[0], { type: 'join', buyin: 7 });
  const player = view(room, ids[0]).players[0];
  assert.deepEqual([player.buyins, player.stack, player.cashout, player.net], [1000, 7, 0, -993]);
});

for (const game of ['NLH', 'PLO4', 'PLO5']) test(`${game}: force preserves a live hand, attribution and balances until explicit resume`, () => {
  const room = fixture(game);
  command(room, ids[2], {type:'join', name:'Charlie', buyin:1000});
  startHand(room, 11000);
  const player = room.players[0];
  const force = {type:'force_sit_out', target:'seat-0-0'};
  const before = [player.stack, player.buyins, player.total, player.cards];
  assert.throws(() => command(room, 'spectator', force));
  assert.throws(() => command(room, player.id, force));
  command(room, ids[1], force);
  command(room, ids[2], force);
  assert.equal(player.satOutBy.id, ids[1]);
  assert.equal(player.sittingOut, undefined);
  assert.deepEqual([player.stack, player.buyins, player.total, player.cards], before);
  assert.throws(() => command(room, player.id, {type:'resume_playing'}));
  while (room.turn) act(room, room.turn, 'fold', 0, 12000);
  assert.equal(player.sittingOut, true);
  assert.equal(room.sitOutNotice.message, 'Alice has been sat out by Bob.');
  startHand(room, room.payoutFinishedAt + 1);
  assert.equal(player.inHand, false);
  assert.equal(player.total, 0);
  command(room, player.id, {type:'resume_playing'});
  assert.equal(player.inHand, false);
  while (room.turn) act(room, room.turn, 'fold');
  startHand(room, room.payoutFinishedAt + 1);
  assert.equal(player.inHand, true);
});

test('disconnect and reconnect preserve the clock and a manual decision resets the streak', () => {
  const room = fixture();
  startHand(room, 11000);
  const player = room.players[0];
  const deadline = room.deadline;
  for (const present of [[], ids]) tick(room, deadline - 1, false, new Set(present));
  assert.equal(room.deadline, deadline);
  assert.equal(player.disconnectedTimeouts || 0, 0);
  tick(room, deadline, false, new Set());
  startHand(room, room.payoutFinishedAt + 1);
  act(room, room.turn, 'call');
  act(room, player.id, 'check');
  assert.equal(player.disconnectedTimeouts, 0);
});

test('forced all-in player stays in both runouts and can reload while sitting out', () => {
  const room = fixture();
  startHand(room, 11000);
  while (room.turn) {
    const l = legal(room, room.turn);
    act(room, room.turn, l.canRaise ? 'raise' : l.call ? 'call' : 'check', l.max, 12000);
  }
  assert.equal(room.phase, 'runout_vote');
  const p = room.players[0];
  command(room, ids[1], {type:'force_sit_out', target:'seat-0-0'});
  assert.equal(p.folded, false);
  for (const voter of room.runVote.voters) command(room, voter.id, {type:'runout_vote', choice:2}, room.runVote.opensAt);
  tick(room, room.runVote.deadline);
  assert.equal(room.runCount, 2);
  assert.equal(p.sittingOut, true);
  assert.equal(room.players.reduce((n, seat) => n + seat.stack, 0), 2000);
  command(room, p.id, {type:'rebuy', amount:100});
  assert.equal(p.sittingOut, true);
  command(room, p.id, {type:'stand_up'}, room.payoutFinishedAt + 1);
  assert.equal(p.left, true);
  assert.equal(room.players.reduce((n, seat) => n + seat.stack + seat.cashout - seat.buyins, 0), 0);
});

test('legacy seat states and refreshes resolve to the correct prompt and badge', async () => {
  const { resumeMessage, seatStatus } = await import('../lib/seat-status.mjs');
  const seat = { sittingOut:true, away:true, disconnected:true };
  assert.equal(resumeMessage(seat), '');
  assert.equal(resumeMessage({...seat, disconnectedTimeouts:2}), 'You were automatically sat out due to repeated disconnection.');
  assert.equal(resumeMessage({...seat, sitOutReason:'automatic_inactivity'}), 'You were automatically sat out because you missed two consecutive turns.');
  assert.equal(resumeMessage({...seat, sitOutReason:'forced', satOutBy:{name:'Ashish'}}), 'You were made to sit out by Ashish.');
  assert.equal(seatStatus(seat, false, true), 'Sitting out');
  assert.equal(seatStatus({disconnectedTimeouts:1}, true, true), 'Timeout 1/2');
  assert.equal(seatStatus({stack:10}, true, true), 'Joining next hand');
});
