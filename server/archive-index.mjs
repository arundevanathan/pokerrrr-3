import { archiveRevision } from '../lib/archive-revision.mjs';

const PAGE_SIZE = 128;
const MAX_RETAINED = 4096; // Peak histories beyond this remain readable, not resident.
const TTL_MS = 120_000; // Legacy/manual writes that predate generation updates self-heal.
const projections = new WeakMap();

export async function scanPrefix(storage, prefix) {
  const records = [];
  let startAfter;
  for (;;) {
    const page = await storage.list({prefix, limit: PAGE_SIZE, ...(startAfter && {startAfter})});
    records.push(...page.values());
    if (page.size < PAGE_SIZE) return records;
    startAfter = [...page.keys()].at(-1);
  }
}

export async function readIndexed(storage, prefix) {
  if (typeof storage.get !== 'function') return null;
  let indexes = projections.get(storage);
  if (!indexes) projections.set(storage, indexes = new Map());
  for (let attempt = 0; attempt < 2; attempt++) {
    const revision = await archiveRevision(storage);
    // An unversioned or legacy archive is read authoritatively until the first
    // version-aware writes. Do not infer cache validity from a missing marker.
    if (!revision) return null;
    let entry = indexes.get(prefix);
    if (!entry || entry.revision !== revision || Date.now() >= entry.expires) {
      const pending = scanPrefix(storage, prefix).then(records => prefix === 'session:'
        ? records.filter(r => Number.isFinite(r.closedAt) && (r.completed !== 0 || r.players?.length !== 0)).sort(compareClosed)
        : records);
      entry = {revision, expires: Infinity, pending};
      indexes.set(prefix, entry);
    }
    try {
      const records = await entry.pending;
      if (entry.expires === Infinity) entry.expires = Date.now() + TTL_MS;
      if (indexes.get(prefix) === entry && records.length > MAX_RETAINED) indexes.delete(prefix);
      if (revision === await archiveRevision(storage)) return {revision, records};
    } catch (error) {
      if (indexes.get(prefix) === entry) indexes.delete(prefix);
      throw error;
    }
  }
  // The caller can use a coherent transactional fallback when a mutation raced us.
  return null;
}

// Preserve descending timestamp and code sort from legacy history.
export const compareClosed = (a,b) => b.closedAt - a.closedAt || b.code.localeCompare(a.code);
function lowerBound(rows, before) {
  let left = 0, right = rows.length;
  while (left < right) {
    const i = (left + right) >>> 1;
    if (before(rows[i])) left = i + 1;
    else right = i;
  }
  return left;
}
export function closedRows(rows, start, end, cursor, limit) {
  const startIndex = lowerBound(rows, r => r.closedAt >= end ||
    !!cursor && (r.closedAt > cursor.closedAt || r.closedAt === cursor.closedAt && r.code.localeCompare(cursor.code) >= 0));
  const endIndex = lowerBound(rows, r => r.closedAt >= start);
  return rows.slice(startIndex, limit === undefined ? Math.max(startIndex, endIndex) : Math.max(startIndex, Math.min(endIndex, startIndex + limit)));
}
