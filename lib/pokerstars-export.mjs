// PokerStars-style text is a derived export of Dunzo Club records, not a
// PokerStars hand history. Reject incomplete hands rather than inventing facts.
const ranks = '23456789TJQKA', suits = 'cdhs';
const card = n => Number.isInteger(n) && n >= 0 && n < 52 ? ranks[n % 13] + suits[Math.floor(n / 13)] : null;
const cards = list => list.map(card).join(' ');
const amount = n => Number.isSafeInteger(n) && n >= 0;
const bracket = list => `[${cards(list)}]`;

export function pokerStarsHand(code, hand, viewerId, sessionBlinds) {
  const audit = hand.audit, players = audit?.players, actions = audit?.actions, blinds = audit?.blinds;
  const game = { NLH: "Hold'em No Limit", PLO4: 'Omaha Pot Limit', PLO5: '5 Card Omaha Pot Limit' }[hand.game];
  if (!game || !Array.isArray(players) || players.length < 2 || !Array.isArray(actions) || !Array.isArray(blinds) || blinds.length !== 2) throw Error('Missing game, players, actions or blinds');
  if (!Number.isSafeInteger(hand.number) || hand.number < 1 || hand.number >= 1000000 || !/^[A-Z2-9]{6}$/.test(code)) throw Error('Invalid hand identity');
  if (!Number.isFinite(audit.startedAt) || !Number.isFinite(new Date(audit.startedAt).getTime())) throw Error('Hand start time unavailable');
  const runCount = hand.runCount || 1;
  if (![1, 2].includes(runCount)) throw Error('Unsupported run count');
  if (!amount(hand.pot) || !Array.isArray(hand.result) || !hand.result.length) throw Error('Missing pot or payouts');
  const byId = new Map(players.map(p => [p.playerId, p]));
  const hero = byId.get(viewerId);
  const holeCount = { NLH: 2, PLO4: 4, PLO5: 5 }[hand.game];
  if (!hero || !Array.isArray(hero.holeCards) || hero.holeCards.length !== holeCount || hero.holeCards.some(c => !card(c))) throw Error('Your hole cards are unavailable');
  if (byId.size !== players.length || new Set(players.map(p => p.name)).size !== players.length || players.some(p => !p.name || /[\r\n:[\]]/.test(p.name) || !Number.isInteger(p.seat) || p.seat < 0 || !amount(p.startingStack))) throw Error('Invalid player information');
  const sb = blinds.find(b => b.type === 'small_blind'), bb = blinds.find(b => b.type === 'big_blind');
  if (!sb || !bb || !byId.has(sb.playerId) || !byId.has(bb.playerId) || !amount(sb.amount) || !amount(bb.amount) || !sb.amount || !bb.amount) throw Error('Invalid blinds');
  const nominal = audit.nominalBlinds || sessionBlinds;
  if (!nominal || !amount(nominal.sb) || !amount(nominal.bb) || !nominal.sb || nominal.bb < nominal.sb || sb.amount > nominal.sb || bb.amount > nominal.bb) throw Error('Nominal blinds are unavailable or invalid');
  // Rabbit cards were never part of the betting board.
  const rawBoard = hand.boards?.[0] || hand.board || [];
  const board = hand.rabbitHunt?.requestedBy ? rawBoard.slice(0, hand.rabbitHunt.boardLength) : rawBoard;
  if (![0, 3, 4, 5].includes(board.length) || board.some(c => !card(c))) throw Error('Invalid board');
  const secondBoard = runCount === 2 ? hand.boards?.[1] : null;
  if (runCount === 2 && (board.length !== 5 || !Array.isArray(secondBoard) || secondBoard.length !== 5 || secondBoard.some(c => !card(c)))) throw Error('Both runout boards are required');
  let shared = 0;
  if (secondBoard) {
    while (shared < 5 && board[shared] === secondBoard[shared]) shared++;
    if (![0, 3, 4].includes(shared) || new Set([...board, ...secondBoard.slice(shared)]).size !== 10 - shared) throw Error('Invalid runout boards');
  }
  const utc = new Date(audit.startedAt).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC').replaceAll('-', '/');
  const id = parseInt(code, 36) * 1000000 + hand.number;
  const lines = [`PokerStars Hand #${id}:  ${game} (${nominal.sb}/${nominal.bb}) - ${utc}`,
    `Table 'Dunzo-${code}' ${Math.max(2, ...players.map(p => p.seat + 1))}-max Seat #${audit.dealerSeat + 1} is the button`,
    ...players.map(p => `Seat ${p.seat + 1}: ${p.name} (${p.startingStack} in chips)`),
    `${byId.get(sb.playerId).name}: posts small blind ${sb.amount}`,
    `${byId.get(bb.playerId).name}: posts big blind ${bb.amount}`,
    '*** HOLE CARDS ***', `Dealt to ${hero.name} ${bracket(hero.holeCards)}`];
  let street = 'preflop', paid = new Map([[sb.playerId, sb.amount], [bb.playerId, bb.amount]]), high = nominal.bb;
  const order = ['preflop', 'flop', 'turn', 'river'];
  const returns = hand.uncalledReturns || [];
  if (!Array.isArray(returns) || returns.some(entry => !order.includes(entry.phase) || !amount(entry.amount)) ||
      !actions.every(a => amount(a.chipsAdded)) ||
      sb.amount + bb.amount + actions.reduce((sum, a) => sum + a.chipsAdded, 0) - returns.reduce((sum, entry) => sum + entry.amount, 0) !== hand.pot) throw Error('Contributions and pot do not reconcile');
  const emitReturns = phase => { for (const entry of returns.filter(r => r.phase === phase)) {
    const player = byId.get(entry.id); if (!player || !amount(entry.amount)) throw Error('Invalid returned bet');
    lines.push(`Uncalled bet (${entry.amount}) returned to ${player.name}`);
  } };
  const nextStreet = next => {
    while (order.indexOf(street) < order.indexOf(next)) {
      emitReturns(street); street = order[order.indexOf(street) + 1]; paid = new Map(); high = 0;
      if (street === 'flop' && board.length >= 3) lines.push(`*** FLOP *** ${bracket(board.slice(0, 3))}`);
      else if (street === 'turn' && board.length >= 4) lines.push(`*** TURN *** ${bracket(board.slice(0, 3))} ${bracket(board.slice(3, 4))}`);
      else if (street === 'river' && board.length >= 5) lines.push(`*** RIVER *** ${bracket(board.slice(0, 4))} ${bracket(board.slice(4, 5))}`);
      else throw Error('Action refers to a missing board card');
    }
  };
  for (const a of actions) {
    if (!byId.has(a.playerId) || !order.includes(a.street) || order.indexOf(a.street) < order.indexOf(street) || !amount(a.chipsAdded)) throw Error('Invalid action');
    nextStreet(a.street);
    const total = (paid.get(a.playerId) || 0) + a.chipsAdded, name = byId.get(a.playerId).name;
    if (Number.isFinite(a.streetTotal) && total !== a.streetTotal) throw Error('Action amounts do not reconcile');
    let text;
    if (a.type === 'fold' && a.chipsAdded === 0) text = 'folds';
    else if (a.type === 'check' && a.chipsAdded === 0) text = 'checks';
    else if (a.type === 'call' && a.chipsAdded > 0) text = `calls ${a.chipsAdded}`;
    else if (a.type === 'bet' && a.chipsAdded > 0) text = `bets ${a.chipsAdded}`;
    else if (a.type === 'raise' && total > high) text = `raises ${total - high} to ${total}`;
    else throw Error('Unsupported action');
    lines.push(`${name}: ${text}${a.allIn ? ' and is all-in' : ''}`);
    paid.set(a.playerId, total); high = Math.max(high, total);
  }
  if (runCount === 2 && order.indexOf(street) > order.indexOf(shared ? order[shared - 2] : 'preflop')) throw Error('Actions after shared board');
  if (runCount === 2 && shared) nextStreet(order[shared - 2]);
  if (runCount === 1 && board.length) nextStreet(order[board.length - 2]);
  emitReturns(street);
  const revealed = [...(hand.showdown || []), ...(hand.reveals || [])];
  const showCards = () => {
    const emitted = new Set();
    for (const shown of revealed) {
      const player = players.find(p => p.name === shown.name);
      if (!player || emitted.has(player.playerId)) continue;
      if (!Array.isArray(shown.cards) || shown.cards.length !== holeCount || shown.cards.some(c => !card(c))) throw Error('Invalid revealed cards');
      lines.push(`${player.name}: shows ${bracket(shown.cards)}`); emitted.add(player.playerId);
    }
  };
  const hasSidePot = hand.result.some(result => (result.pots || []).some(p => p.label !== 'Main pot'));
  const emitBoard = (cards, label) => {
    if (shared < 3) lines.push(`*** ${label} FLOP *** ${bracket(cards.slice(0, 3))}`);
    if (shared < 4) lines.push(`*** ${label} TURN *** ${bracket(cards.slice(0, 3))} ${bracket(cards.slice(3, 4))}`);
    lines.push(`*** ${label} RIVER *** ${bracket(cards.slice(0, 4))} ${bracket(cards.slice(4, 5))}`);
  };
  const awards = [];
  let totalWon = 0;
  for (const winner of hand.result) {
    const player = byId.get(winner.id) || players.find(p => p.name === winner.name);
    const won = winner.wonAmount ?? winner.amount;
    if (!player || !amount(won)) throw Error('Invalid payout');
    if ((runCount === 2 || hasSidePot) && won) {
      if (!Array.isArray(winner.pots) || winner.pots.reduce((sum, p) => sum + p.amount, 0) !== won) throw Error('Missing run or side-pot payout details');
      for (const pot of winner.pots) {
        if (!amount(pot.amount) || ![1, 2].includes(pot.run) || pot.run > runCount || !/^Main pot$|^Side pot [1-9]\d*$/.test(pot.label)) throw Error('Invalid pot payout');
        awards.push({ name: player.name, amount: pot.amount, run: pot.run, label: pot.label });
      }
    } else if (won) awards.push({ name: player.name, amount: won, run: 1, label: 'Main pot' });
    totalWon += won;
  }
  if (totalWon !== hand.pot) throw Error('Pot and payouts do not reconcile');
  const emitAwards = run => { for (const award of awards.filter(p => p.run === run)) {
    const suffix = hasSidePot ? award.label === 'Main pot' ? 'main pot' : `side pot-${award.label.slice(9)}` : 'pot';
    lines.push(`${award.name} collected ${award.amount} from ${suffix}`);
  } };
  if (runCount === 2) {
    for (const [i, runBoard] of [board, secondBoard].entries()) emitBoard(runBoard, i ? 'SECOND' : 'FIRST');
    for (const i of [0, 1]) {
      const label = i ? 'SECOND' : 'FIRST';
      lines.push(`*** ${label} SHOW DOWN ***`); showCards(); emitAwards(i + 1);
    }
  } else { if (revealed.length) { lines.push('*** SHOW DOWN ***'); showCards(); } emitAwards(1); }
  lines.push('*** SUMMARY ***', `Total pot ${hand.pot} | Rake 0`);
  if (runCount === 2) lines.push('Hand was run twice', `FIRST Board ${bracket(board)}`, `SECOND Board ${bracket(secondBoard)}`);
  else if (board.length) lines.push(`Board ${bracket(board)}`);
  return lines.join('\r\n');
}

export function pokerStarsExport(games, viewerId) {
  const hands = [], skipped = [];
  let omitted = 0;
  for (const { code, hands: entries, nominalBlinds } of games) for (const hand of entries) {
    if (Array.isArray(hand.audit?.players) && hand.audit.players.length >= 2 && !hand.audit.players.some(p => p.playerId === viewerId)) { omitted++; continue; }
    try { hands.push(pokerStarsHand(code, hand, viewerId, nominalBlinds)); }
    catch (error) { skipped.push(`${code} hand ${hand.number}: ${error.message}`); }
  }
  return { text: hands.join('\r\n\r\n\r\n') + (hands.length ? '\r\n\r\n\r\n' : ''), skipped, omitted };
}
