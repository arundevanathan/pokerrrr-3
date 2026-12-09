import { z } from 'zod';
export const PROTOCOL_VERSION = 4;
export const isBet = type => ['fold', 'check', 'call', 'raise'].includes(type);
export const usesBettingDecision = type => isBet(type) || type === 'extend_turn';
export const playerToken = z.string().uuid();
export const roomCode = z.string().regex(/^[A-Z2-9]{6}$/);
const chips = z.number().int().min(1).max(100000000);
const payloads = {
  create: z.object({
    name: z.string().trim().min(1).max(24),
    takeSeat: z.boolean().optional(),
    sb: chips.optional(),
    bb: z.number().int().min(2).max(100000).multipleOf(2).optional(),
    games: z.array(z.enum(['NLH', 'PLO4', 'PLO5'])).min(1).max(3).refine(v => new Set(v).size === v.length, 'Select each game once').optional(),
    buyin: chips.optional(),
    seats: z.number().int().min(2).max(8).optional(),
    timer: z.union([z.literal(10), z.literal(15), z.literal(20), z.literal(30)]).optional(),
    sessionMinutes: z.union([z.literal(30), z.literal(60), z.literal(90)]).optional(),
    rotation: z.number().int().min(2).max(4).optional()
  }),
  join: z.object({
    name: z.string().trim().min(1).max(24),
    seat: z.number().int().min(0).max(7).optional(),
    buyin: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional()
  }),
  force_sit_out: z.object({ target: z.string().regex(/^seat-[0-7]-\d+$/) }),
  set_away: z.object({ away: z.boolean() }),
  extend_session: z.object({ minutes: z.union([z.literal(15), z.literal(30)]) }),
  raise: z.object({
    amount: chips
  }),
  rebuy: z.object({
    amount: chips
  }),
  runout_vote: z.object({
    choice: z.union([z.literal(1), z.literal(2)])
  }),
  rabbit_hunt: z.object({}),
  reveal_cards: z.object({}),
  rotation: z.object({
    rotation: z.number().int().min(2).max(4)
  }),
  paid: z.object({
    index: z.number().int().min(0).max(100)
  })
};
const types = ['create', 'join', 'raise', 'rebuy', 'runout_vote', 'rabbit_hunt', 'reveal_cards', 'rotation', 'paid', 'fold', 'call', 'check', 'deal', 'ready', 'pause', 'end', 'stand_up', 'cancel_stand_up', 'set_away', 'force_sit_out', 'resume_playing', 'extend_session', 'extend_turn'];
const envelope = z.object({
  protocol: z.literal(PROTOCOL_VERSION),
  commandId: z.string().uuid(),
  type: z.enum(types),
  code: roomCode.optional(),
  version: z.number().int().nonnegative().optional(),
  handId: z.number().int().nonnegative().optional(),
  decision: z.string().min(1).max(256).optional()
}).passthrough();
// Validate the envelope separately, then reject unknown payload fields by action.
export function parseCommand(value) {
  const base = envelope.parse(value);
  const payload = (payloads[base.type] || z.object({})).strict().parse(Object.fromEntries(Object.entries(value).filter(([key]) => !['protocol', 'commandId', 'type', 'code', 'version', 'handId', 'decision'].includes(key))));
  if (base.decision !== undefined && !usesBettingDecision(base.type)) throw new Error('Only turn actions accept a betting decision');
  if (base.type === 'extend_turn' && base.decision === undefined) throw new Error('Current betting decision required');
  if (base.type !== 'create' && !base.code) throw new Error('Session code required');
  if (!['create', 'join'].includes(base.type) && base.version === undefined) throw new Error('State version required');
  return {
    protocol: base.protocol,
    commandId: base.commandId,
    type: base.type,
    ...(base.code && {
      code: base.code
    }),
    ...(base.version !== undefined && {
      version: base.version
    }),
    ...(base.handId !== undefined && {
      handId: base.handId
    }),
    ...(base.decision !== undefined && { decision: base.decision }),
    ...payload
  };
}
export function commandEnvelope(input, room) {
  return {
    ...input,
    protocol: PROTOCOL_VERSION,
    commandId: crypto.randomUUID(),
    ...(room && {
      version: room.version,
      handId: room.handStartedAt || 0
    }),
    ...(room?.bettingDecision && usesBettingDecision(input.type) && { decision: room.bettingDecision })
  };
}
