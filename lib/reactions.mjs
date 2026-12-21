// Shared reaction catalogue. Add a renderer and sound with the same id on the client.
export const REACTIONS = Object.freeze({
  chappal: Object.freeze({ id: 'chappal', label: 'Chappal', icon: '🩴', duration: 1200, impactAt: 420, jolt: true }),
  cheers: Object.freeze({ id: 'cheers', label: 'Cheers', icon: '🍺', duration: 1400, impactAt: 500, jolt: false }),
  tomato: Object.freeze({ id: 'tomato', label: 'Tomato Splat', icon: '🍅', duration: 1200, impactAt: 340, jolt: true }),
  laugh: Object.freeze({ id: 'laugh', label: 'Laughing Face', icon: '😂', duration: 1400, impactAt: 400, jolt: false }),
  lucky: Object.freeze({ id: 'lucky', label: 'Lucky Bastard', icon: '😎', duration: 1800, impactAt: 400, jolt: false }),
  badBeat: Object.freeze({ id: 'badBeat', label: 'Bad Beat', icon: '😫', duration: 1800, impactAt: 400, jolt: false }),
  bluffer: Object.freeze({ id: 'bluffer', label: 'Bullshit', icon: '💩', duration: 2350, impactAt: 1128, jolt: true }),
  eggSplat: Object.freeze({ id: 'eggSplat', label: 'Egg Splat', icon: '🥚', duration: 1550, impactAt: 340, jolt: true }),
  dance: Object.freeze({ id: 'dance', label: 'Dance', icon: '💃', duration: 2200, impactAt: 660, jolt: false }),
  bucket: Object.freeze({ id: 'bucket', label: 'Bucket Splash', icon: '🪣', duration: 2000, impactAt: 1000, jolt: true })
});

// Club account names are unique. Scope sending only, so every client can render these.
export function canSendReaction(id, accountName) {
  if (!reactionDefinition(id)) return false;
  return !['dance', 'bucket'].includes(id) || accountName === 'Ishita';
}
const retiredReactionLabels = new Map([
  ['punch', { label: 'Punch', icon: '🥊' }],
  ['money', { label: 'Money Flying', icon: '💸' }],
  ['crown', { label: 'Crown', icon: '👑' }],
  ['duck', { label: 'Duck', icon: '🦆' }]
]);
export const reactionHistoryLabel = id => reactionDefinition(id) || retiredReactionLabels.get(id);
export const REACTION_COOLDOWN_MS = 3000;
export const REACTION_LEAD_MS = 200;
export const reactionsEnabled = environment => environment === 'production' || environment === 'staging' || environment === 'local';

export function reactionDefinition(id) {
  return typeof id === 'string' && Object.hasOwn(REACTIONS, id) ? REACTIONS[id] : null;
}

export const RIVER_KING = Object.freeze({ id: 'riverKing', label: 'River King', duration: 2400, impactAt: 400, jolt: false });
export const RIVER_KING_SPLASH = Object.freeze({ id: 'riverKingSplash', label: 'Bad Beat', duration: 2240, impactAt: 570, jolt: true });
export const RIVER_KING_SPLASH_DELAY_MS = 820;
export const effectDefinition = id => id === 'riverKing' ? RIVER_KING : id === RIVER_KING_SPLASH.id ? RIVER_KING_SPLASH : reactionDefinition(id);

// Never replay on reconnect, tab restore or repeated HTTP/socket delivery.
export function acceptReaction(event, code, seen, now = Date.now()) {
  const definition = effectDefinition(event?.reaction);
  if (!definition || event.code !== code || typeof event.id !== 'string' || seen.has(event.id)
    || !Number.isFinite(event.startedAt) || now >= event.startedAt + definition.duration
    || event.startedAt > now + (event.reaction === 'riverKing' || event.reaction === RIVER_KING_SPLASH.id ? 120000 : 2000) || !(event.from?.seat === null || Number.isInteger(event.from?.seat))
    || !Number.isInteger(event.to?.seat) || event.from.seat !== null && event.from.seat === event.to.seat) return false;
  seen.set(event.id, event.startedAt + definition.duration);
  for (const [id, expiresAt] of seen) if (expiresAt < now - 5000) seen.delete(id);
  return true;
}
