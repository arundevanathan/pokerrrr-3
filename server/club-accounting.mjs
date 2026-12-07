import { accountingView, OPENING_WEEK, SETTLEMENT_PREFIX } from '../lib/club-accounting.mjs';
import { TableError, TableService } from './table-service.mjs';


async function previewId(preview) {
  // Omit live clock time. A changed week, total or instruction requires a new confirmation.
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(preview)));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function settlements(storage) {
  const records = [];
  let startAfter;
  for (;;) {
    const page = await storage.list({ prefix: SETTLEMENT_PREFIX, limit: 128, ...(startAfter && { startAfter }) });
    records.push(...page.values());
    if (page.size < 128) return records;
    startAfter = [...page.keys()].at(-1);
  }
}

export async function clubAccounting(storage, roster, player, action = { type: 'read' }, now = Date.now()) {
  const canUndo = ['Dunzo', 'Arun'].includes(player.name);
  async function run(tx) {
    const history = await settlements(tx);
    if (action.type === 'undo') {
      if (!canUndo) throw new TableError('Only the club administrator can undo a settlement', 403);
      const latest = history.filter(s => !s.reversedAt).sort((a, b) => b.end - a.end)[0];
      if (!latest || latest.id !== action.id) throw new TableError('Only the latest paid settlement can be undone', 409);
      await tx.put(SETTLEMENT_PREFIX + latest.id, { ...latest, reversedAt: now, reversedBy: player.name, reversedById: player.id });
      return { ok: true };
    }
    const activeCode = await tx.get('active');
    const active = activeCode ? await tx.get('room:' + activeCode) : null;
    const view = accountingView({
      now: Math.max(now, ...history.filter(s => s.early).map(s => s.end)),
      settlements: history,
      records: await new TableService(tx).completedGames(),
      active: active?.phase !== 'closed' ? active : null,
      roster
    });
    if (action.type === 'read') {
      const { weekly, monthly, history } = view;
      return { weekly, monthly, history, opening: OPENING_WEEK, roster, canUndo };
    }
    if (typeof action.includeCurrent !== 'boolean') throw new TableError('Choose a settlement scope');
    if (action.type === 'confirm') {
      const existing = history.find(s => s.previewId === action.id && !s.reversedAt);
      if (existing) return { settlement: existing };
    }
    const preview = view.preview(action.includeCurrent);
    if (preview.error) {
      if (action.type === 'confirm') throw new TableError(preview.error, 409);
      return preview;
    }
    // Include reversal history so a receipt from before an undo cannot be replayed.
    const id = await previewId({ preview, reversals: history.filter(s => s.reversedAt).map(s => s.id) });
    if (action.type === 'preview') return { ...preview, id };
    if (action.type !== 'confirm') throw new TableError('Invalid settlement action');
    if (action.id !== id) throw new TableError('The balances or included weeks changed. Review a fresh preview.', 409);
    const end = preview.end ?? Math.max(now + 1, preview.weeks.at(-1).start + 1);
    const settlement = {
      ...preview,
      end,
      weeks: preview.weeks.map(week => ({ ...week, end: week.current ? end : week.end, current: false, paid: true })),
      id,
      previewId: id,
      paidAt: now,
      paidBy: player.name,
      paidById: player.id
    };
    await tx.put(SETTLEMENT_PREFIX + id, settlement);
    return { settlement };
  }
  // ClubTable serializes requests and game alarms. The transaction makes the
  // receipt and its accounting boundary durable together.
  return ['confirm', 'undo'].includes(action.type) ? storage.transaction(run) : run(storage);
}
