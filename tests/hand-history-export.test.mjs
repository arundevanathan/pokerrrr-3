import test from 'node:test';
import assert from 'node:assert/strict';
import { newRoom, command, finish, startHand, view } from '../lib/poker.mjs';
import { actionLogCsv, handDataCsv, adminHandDataCsv } from '../lib/hand-history-export.mjs';

const host = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const card = text => 'cdhs'.indexOf(text[1]) * 13 + '23456789TJQKA'.indexOf(text[0]);
function room() {
  const value = newRoom('ABC234', host, { name: 'Host', seats: 3, sb: 5, bb: 10, buyin: 1000, rotation: 2 });
  command(value, 'friend', { type: 'join', name: 'Friend' });
  command(value, 'folder', { type: 'join', name: 'Folder' });
  startHand(value, 1000);
  value.phase = 'flop';
  value.board = [card('2c'), card('3d'), card('4h')];
  value.players.forEach((player, index) => {
    player.inHand = true;
    player.folded = index !== 0;
    player.total = 10;
  });
  return value;
}

test('Rabbit Hunt is a five-second, seated-player public board reveal after an uncontested hand', () => {
  const value = room();
  finish(value, true, 2000);
  assert.equal(value.phase, 'showdown');
  assert.equal(value.rabbitHunt.deadline, 7000);
  assert.equal(value.history[0].rabbitHunt.cards.length, 0);
  command(value, 'folder', { type: 'rabbit_hunt' }, 3000);
  assert.equal(value.board.length, 5);
  assert.equal(value.history[0].rabbitHunt.cards.length, 2);
  assert.equal(value.history[0].rabbitHunt.requestedBy, 'folder');
  assert.throws(() => command(value, 'friend', { type: 'rabbit_hunt' }, 3001), /not available/);
});

test('Rabbit Hunt is also offered before the flop and reveals the full remaining board', () => {
  const value = room();
  value.board = [];
  value.phase = 'preflop';
  finish(value, true, 2000);
  assert.equal(value.rabbitHunt.boardLength, 0);
  command(value, host, { type: 'rabbit_hunt' }, 3000);
  assert.equal(value.board.length, 5);
  assert.equal(value.history[0].rabbitHunt.cards.length, 5);
});

test('a folded player can voluntarily reveal after a hand and the table sees only that public reveal', () => {
  const value = room();
  const folded = value.players.find(player => player.id === 'folder');
  finish(value, true, 2000);
  assert.equal(view(value, host).players.find(p => p.name === 'Folder').cards, undefined);
  command(value, folded.id, { type: 'reveal_cards' }, 2500);
  const publicPlayers = view(value, host).players;
  assert.deepEqual(publicPlayers.find(p => p.name === 'Folder').cards, folded.cards);
  assert.equal(publicPlayers.find(p => p.name === 'Friend').cards, undefined);
  command(value, host, { type: 'reveal_cards' }, 2501);
  assert.deepEqual(view(value, 'friend').players.find(p => p.name === 'Host').cards, value.players.find(p => p.id === host).cards);
  const next = structuredClone(value);
  startHand(next, 9000);
  assert.equal(view(next, host).players.find(p => p.name === 'Folder').cards, undefined);
  const publicHistory = view(value, host).history[0];
  assert.ok(publicHistory.showdown.some(player => player.name === 'Folder'));
  assert.deepEqual(publicHistory.showdown.find(player => player.name === 'Folder').cards, folded.cards);
});

test('action-log CSV keeps Action Log columns and never emits an unrevealed folded hand', () => {
  const heroCards = [card('Ac'), card('Kd')], hiddenCards = [card('Qs'), card('Jh')];
  const csv = actionLogCsv({
    code: 'ABC234',
    viewerId: host,
    session: { code: 'ABC234' },
    hands: [{
      number: 1,
      game: 'NLH',
      board: [card('2c'), card('3d'), card('4h')],
      runCount: 1,
      showdown: [],
      audit: {
        startedAt: Date.UTC(2026, 9, 1), dealerSeat: 0,
        players: [
          { playerId: host, name: 'Hero', seat: 0, startingStack: 1000, holeCards: heroCards },
          { playerId: 'folder', name: 'Folder', seat: 1, startingStack: 1000, holeCards: hiddenCards }
        ],
        blinds: [{ type: 'small_blind', playerId: host, amount: 5 }, { type: 'big_blind', playerId: 'folder', amount: 10 }],
        actions: [{ street: 'preflop', playerId: 'folder', type: 'fold', chipsAdded: 0, stackAfter: 990 }]
      }
    }]
  });
  assert.match(csv.split('\r\n')[0], /^"Hand ID","Date","Session","Street","Seq","Player","Pos","Action","Size","Stack After"/);
  assert.match(csv, /Ac Kd/);
  assert.ok(!csv.includes('Qs Jh'));
  assert.match(csv, /"post SB"/);
});

test('multi-game CSV preserves per-hand visibility and emits a single header', () => {
  const makeHand = (playerId, holeCards, shown) => ({
    number: 1,
    game: 'NLH',
    completedAt: Date.UTC(2026, 10, 19),
    board: [card('2c'), card('3d'), card('4h')],
    showdown: shown ? [{ name: 'Showdown player', cards: [card('5s'), card('6s')] }] : [],
    reveals: shown ? [{ name: 'Voluntary reveal', cards: [card('7s'), card('8s')] }] : [],
    audit: { dealerSeat: 0, players: [{ playerId, name: 'Player', seat: 0, holeCards }] }
  });
  const csv = handDataCsv([
    { code: 'ABC234', hands: [makeHand(host, [card('Ac'), card('Kd')], true)] },
    { code: 'BCD234', hands: [makeHand(host, [card('9h'), card('Th')], false)] },
    { code: 'CDE234', hands: [makeHand('other', [card('Qs'), card('Jh')], false)] }
  ], host);
  assert.equal(csv.match(/"Hand ID"/g).length, 1);
  assert.match(csv, /ABC234[\s\S]*5s 6s[\s\S]*7s 8s[\s\S]*BCD234[\s\S]*9h Th/);
  assert.match(csv, /CDE234/);
  assert.doesNotMatch(csv, /Qs Jh/);
});


test('a nonparticipant sees every audited hand with public cards only', () => {
  const hand = {
    number: 1, game: 'NLH', completedAt: Date.UTC(2026, 10, 20),
    board: [card('2c'), card('3d'), card('4h')],
    showdown: [{ name: 'Shown', cards: [card('5s'), card('6s')] }],
    reveals: [{ name: 'Revealed', cards: [card('7s'), card('8s')] }],
    audit: { dealerSeat: 0, players: [
      { playerId: host, name: 'Host', seat: 0, startingStack: 1000, holeCards: [card('Ac'), card('Kd')] },
      { playerId: 'folder', name: 'Folder', seat: 1, startingStack: 1000, holeCards: [card('Qs'), card('Jh')] }
    ], actions: [{ playerId: 'folder', type: 'fold', street: 'preflop', chipsAdded: 0, stackAfter: 1000 }] }
  };
  const games = [{ code: 'ABC234', hands: [hand] }];
  const csv = handDataCsv(games, 'observer');
  assert.match(csv, /ABC234/);
  assert.match(csv, /"fold"/);
  assert.match(csv, /2c 3d 4h/);
  assert.match(csv, /Shown: 5s 6s/);
  assert.match(csv, /Revealed: 7s 8s/);
  assert.doesNotMatch(csv, /Ac Kd|Qs Jh/);
  const columns = csv.split('\r\n')[0].split(',');
  const heroColumn = columns.indexOf('"Hero Hole Cards"');
  assert.ok(heroColumn >= 0);
  for (const row of csv.split('\r\n').slice(1)) assert.equal(row.split(',')[heroColumn], '""');
  assert.match(handDataCsv(games, host), /Ac Kd/);
  assert.doesNotMatch(handDataCsv(games, host), /Qs Jh/);
  assert.match(handDataCsv(games, 'folder'), /Qs Jh/);
});

 test('admin export includes folded cards for every variant without changing public CSV', () => {
  for (const [game, count] of [['NLH', 2], ['PLO4', 4], ['PLO5', 5]]) {
    const holeCards = ['Qs', 'Jh', 'Tc', '9d', '8s'].slice(0, count);
    const games = [{ code: 'ABC234', hands: [{ number: 1, game, completedAt: Date.UTC(2026, 10, 20), audit: { dealerSeat: 0, players: [{ playerId: 'folder', name: 'Folder', seat: 0, holeCards: holeCards.map(card) }], actions: [{ playerId: 'folder', type: 'fold', street: 'preflop' }] } }] }];
    const admin = adminHandDataCsv(games, host);
    assert.ok(admin.includes('All Hole Cards'));
    assert.ok(admin.includes('Folder: ' + holeCards.join(' ')));
    assert.ok(!handDataCsv(games, host).includes(holeCards.join(' ')));
    assert.ok(!handDataCsv(games, host).includes('All Hole Cards'));
  }
});
