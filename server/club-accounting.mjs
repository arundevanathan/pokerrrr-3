import { accountingView, orderAccountingGames, OPENING_WEEK, SETTLEMENT_PREFIX } from '../lib/club-accounting.mjs';
import { TableError, TableService } from './table-service.mjs';
import { archiveRevision, advanceArchiveRevision } from '../lib/archive-revision.mjs';
import { readIndexed, scanPrefix } from './archive-index.mjs';


const cachedAccountingOrder = new WeakMap();
function accountingOrder(records) {
  let ordered = cachedAccountingOrder.get(records);
  if (!ordered) cachedAccountingOrder.set(records, ordered = orderAccountingGames(records));
  return ordered;
}

async function previewId(preview) {
  // Omit live clock time. A changed week, total or instruction requires a new confirmation.
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(preview)));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function activeGame(tx) {
  const code = await tx.get('active');
  return code ? tx.get('room:' + code) : null;
}

async function captureReadModel(storage) {
  const indexes = async () => Promise.all([
    readIndexed(storage, SETTLEMENT_PREFIX),
    readIndexed(storage, 'session:')
  ]);
  const authoritative = async tx => ({
    history: await scanPrefix(tx, SETTLEMENT_PREFIX),
    records: await new TableService(tx).completedGames({ fresh: true }),
    active: await activeGame(tx)
  });
  if (typeof storage.transaction !== 'function') return authoritative(storage);
  for (let attempt = 0; attempt < 2; attempt++) {
    const [settled, closed] = await indexes();
    if (!settled || !closed) break;
    if (settled.revision !== closed.revision) continue;
    // Only the generation and live snapshot are read under this lock. Using
    // warm closed rows without this fence can count a closing game twice.
    const captured = await storage.transaction(async tx => {
      if (await archiveRevision(tx) !== closed.revision) return null;
      return { history: settled.records, records: closed.records, active: await activeGame(tx) };
    });
    if (captured) return captured;
  }
  // A close or undo raced both attempts. Prefer correct totals to a stale cache.
  return storage.transaction(authoritative);
}

export async function clubAccounting(storage, roster, player, action = { type: 'read' }, now = Date.now()) {
  const canUndo = ['Dunzo', 'Arun'].includes(player.name);
  async function run(tx, captured) {
    const history = captured?.history ?? await scanPrefix(tx, SETTLEMENT_PREFIX);
    if (action.type === 'undo') {
      if (!canUndo) throw new TableError('Only the club administrator can undo a settlement', 403);
      const latest = history.filter(s => !s.reversedAt).sort((a, b) => b.end - a.end)[0];
      if (!latest || latest.id !== action.id) throw new TableError('Only the latest paid settlement can be undone', 409);
      await tx.put(SETTLEMENT_PREFIX + latest.id, { ...latest, reversedAt: now, reversedBy: player.name, reversedById: player.id });
      await advanceArchiveRevision(tx);
      return { ok: true };
    }
    const active = captured ? captured.active : await activeGame(tx);
    const view = accountingView({
      now: Math.max(now, ...history.filter(s => s.early).map(s => s.end)),
      settlements: history,
      records: captured?.records ?? await new TableService(tx).completedGames({ fresh: true }),
      ordered: captured ? accountingOrder(captured.records) : undefined,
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
    await advanceArchiveRevision(tx);
    return { settlement };
  }
  // Confirm and undo still revalidate using authoritative inputs and update the
  // receipt and projection generation in the same transaction.
  if (['confirm', 'undo'].includes(action.type)) return storage.transaction(run);
  return run(storage, await captureReadModel(storage));
}
