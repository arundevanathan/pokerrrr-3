import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, finish, view, turnEquities, riverKingForPot, startHand } from '../lib/poker.mjs';
import { TableService } from '../server/table-service.mjs';
import { MemoryStorage } from './memory-storage.mjs';
import { acceptReaction, reactionDefinition } from '../lib/reactions.mjs';
const cs = text => text.split(' ').map(c => 'cdhs'.indexOf(c[1]) * 13 + '23456789TJQKA'.indexOf(c[0]));
function fixture(game = 'NLH') {
  const r = newRoom('ABC234', 'alice', { name: 'Alice', bb: 10, buyin: 1000, games: [game] }, 1000);
  const holes = game === 'NLH' ? ['Ah Ad', 'Kh Kd'] : game === 'PLO4' ? ['Ah Ad 3s 4s', 'Kh Kd 5s 6s'] : ['Ah Ad 3s 4s 3h', 'Kh Kd 5s 6s 5h'];
  r.players = holes.map((cards, seat) => ({ id: seat ? 'bob' : 'alice', name: seat ? 'Bob' : 'Alice', seat,
    cards: cs(cards), inHand: true, folded: false, stack: 0, total: 100, bet: 100,
    buyins: 100, cashout: 0, left: false }));
  r.board = cs('2c 7d 9h Jc Kc');
  r.runVote = { revealed: true, sharedBoard: r.board.slice(0, 4), voters: [] };
  r.handEvents = []; r.handStartedAt = 1000; r.boardBeforeAction = 4;
  return r;
}
for (const [game, expected] of [['NLH', 2 / 44], ['PLO4', 6 / 40], ['PLO5', 8 / 38]]) {
  test(`${game}: exact river enumeration, losing turn hand, outright river comeback`, () => {
    const r = fixture(game);
    const eq = turnEquities(r.players, r.players, r.board.slice(0, 4), game);
    assert.ok(Math.abs(eq.get('bob') - expected) < 1e-12);
    assert.ok(Math.abs([...eq.values()].reduce((a, b) => a + b) - 1) < 1e-12);
    finish(r, false, 2000);
    assert.equal(r.riverKings.length, 1);
    assert.equal(r.riverKings[0].winnerId, 'bob');
    assert.equal(r.riverKings[0].badBeatTargetId, 'alice');
    assert.equal(r.riverKings[0].turnEquity, expected);
    assert.deepEqual(r.riverKings[0].sufferedBy, ['alice']);
    assert.equal(r.riverKings[0].potAmount, 200);
    assert.equal(r.history[0].riverKings.length, 1);
    const safe = view(r, 'alice');
    assert.equal(safe.riverKings, undefined);
    assert.equal(JSON.stringify(safe).includes('winnerId'), false);
    assert.equal(JSON.stringify(safe).includes('sufferedBy'), false);
    assert.equal(JSON.stringify(safe).includes('badBeatTargetId'), false);
    assert.equal(JSON.stringify(safe).includes('turnEquity'), false);
  });
}
test('folded holes block rivers; unknown deck order and burns do not affect equity', () => {
  const r = fixture();
  const folded = { id: 'folded', cards: cs('Ks Qd'), inHand: true, folded: true };
  assert.equal(turnEquities([...r.players, folded], r.players, r.board.slice(0, 4), r.game).get('bob'), 1 / 42);
});
test('tied river outcomes contribute fractional equity', () => {
  const players = [{ id: 'a', cards: cs('2c 3d') }, { id: 'b', cards: cs('2d 3c') }];
  const eq = turnEquities(players, players, cs('Ah Kd Qs Jc'), 'NLH');
  assert.equal(eq.get('a'), .5); assert.equal(eq.get('b'), .5);
});
test('rejects ordinary river betting, split pots, uncontested pots, tied/leading turn and >30% equity', () => {
  const r = fixture(), [a, b] = r.players;
  const detect = (eligible = r.players, winners = [b]) => riverKingForPot(r, eligible, r.board, winners, 200, 'Main pot', 1);
  r.runVote = null; assert.equal(detect(), null);
  r.runVote = { revealed: true, sharedBoard: [...r.board] }; assert.equal(detect(), null);
  r.runVote.sharedBoard = r.board.slice(0, 4);
  assert.equal(detect(r.players, [a, b]), null);
  assert.equal(detect([b]), null);
  assert.equal(detect(r.players, [a]), null);
  a.cards = cs('Qh 9h'); b.cards = cs('8s 8d'); r.board = cs('Jh Th 2c 7s Qc');
  // Behind with a flush draw plus several pair/straight outs: above threshold.
  assert.ok(turnEquities(r.players, r.players, r.board.slice(0, 4), 'NLH').get('alice') > .3);
  assert.equal(detect(r.players, [a]), null);
});
test('side pots and twice-run boards record independently; ties on one board do not qualify', () => {
  const r = fixture();
  r.players.push({ ...r.players[0], id: 'carol', name: 'Carol', seat: 2, cards: cs('Ac As'), total: 200, bet: 200 });
  r.players[1].total = 200; r.players[1].bet = 200;
  r.runBoards = [r.board, cs('2c 7d 9h Jc Ks')];
  finish(r, false, 2000);
  assert.equal(r.riverKings.length, 4);
  assert.deepEqual(r.riverKings.map(e => [e.label, e.run, e.potAmount]), [['Main pot', 1, 150], ['Main pot', 2, 150], ['Side pot 1', 1, 100], ['Side pot 1', 2, 100]]);
  assert.equal(new Set(r.riverKings.map(e => e.id)).size, 4);
  const tied = fixture(); tied.players[0].cards = cs('Kh Qd'); tied.players[1].cards = cs('Kd Qc');
  finish(tied, false, 2000); assert.equal(tied.riverKings.length, 0);
});
test('uncontested and rabbit hunt never create records; starting next hand resets events', () => {
  const r = fixture(); r.players[0].folded = true;
  finish(r, true, 2000); assert.deepEqual(r.riverKings, []);
  r.players.forEach(p => { p.stack = 100; });
  startHand(r, 30000); assert.deepEqual(r.riverKings, []);
});
test('analytics records commit once across retries, preserving all independent pot/run records', async () => {
  const storage = new MemoryStorage(), service = new TableService(storage), r = fixture();
  finish(r, false, 2000);
  await service.save(storage, undefined, r);
  await service.save(storage, structuredClone(r), r);
  const records = await storage.list({ prefix: 'river-king:' });
  assert.equal(records.size, 1);
  assert.equal([...records.values()][0].turnEquity, 2 / 44);
});
test('automatic effect cannot be sent manually and is deduplicated/expired by receiver', () => {
  assert.equal(reactionDefinition('riverKing'), null);
  assert.equal(reactionDefinition('riverKingSplash'), null);
  const splash = { id: 'splash-1', code: 'ABC234', reaction: 'riverKingSplash', startedAt: 12500, from: { seat: 1 }, to: { seat: 0 } };
  assert.equal(acceptReaction(splash, 'ABC234', new Map(), 10000), true);
  assert.equal(acceptReaction({ ...splash, to: { seat: 1 } }, 'ABC234', new Map(), 10000), false);
  const event = { id: 'king-1', code: 'ABC234', reaction: 'riverKing', startedAt: 10000, from: { seat: null }, to: { seat: 1 } };
  const seen = new Map();
  assert.equal(acceptReaction(event, 'ABC234', seen, 9000), true);
  assert.equal(acceptReaction(event, 'ABC234', seen, 9001), false);
  assert.equal(acceptReaction(event, 'ABC234', new Map(), 12400), false);
});
