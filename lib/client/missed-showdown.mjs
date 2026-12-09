// Only offer catch-up for a completed hand the mounted table did not present.
// A fresh join, another room, an ordinary showdown and a repeated snapshot
// should not surface old results. Never use history as current game state.
export function missedShowdown(before, after) {
  if (!before || !after || before.code !== after.code || before.createdAt !== after.createdAt ||
    after.completed <= before.completed || after.phase === 'lobby') return null;
  const showingResult = after.phase === 'showdown' && (!after.payoutFinishedAt ||
    !after.serverTime || after.serverTime < after.payoutFinishedAt);
  const latest = after.completed - (showingResult ? 1 : 0);
  return (after.history || []).reduce((best, hand) => hand.number > before.completed &&
    hand.number <= latest && (!best || hand.number > best.number) ? hand : best, null);
}
