export function sitOutReason(player) {
  if (player?.sitOutReason) return player.sitOutReason;
  // Older snapshots only recorded the disconnect streak and seat transition.
  if (player?.sittingOut || player?.pendingSeatAction === 'sit_out') {
    return player.disconnectedTimeouts >= 2 ? 'automatic_disconnection' : 'voluntary';
  }
  return null;
}

export function resumeMessage(player) {
  switch (sitOutReason(player)) {
    case 'forced': return `You were made to sit out by ${player.satOutBy.name}.`;
    case 'automatic_disconnection': return 'You were automatically sat out due to repeated disconnection.';
    case 'automatic_inactivity': return 'You were automatically sat out because you missed two consecutive turns.';
    default: return '';
  }
}

export function seatStatus(player, running, showPresence) {
  if (player.sittingOut) return 'SITTING OUT';
  if (player.pendingSeatAction === 'sit_out') return 'Sitting out next hand';
  if (player.away) return 'Away';
  if (player.disconnectedTimeouts === 1) return 'Timeout 1/2';
  if (showPresence && player.disconnected) return 'Disconnected';
  if (running && !player.inHand && player.stack > 0) return 'Joining next hand';
  return '';
}
