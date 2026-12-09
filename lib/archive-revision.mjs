// Monotonic durable generation for closed games and settlement receipts.
// Writers call inside the same transaction as the underlying change.
export const ARCHIVE_REVISION_KEY = 'archive-projection-revision';
export const archiveRevision = async storage => await storage.get(ARCHIVE_REVISION_KEY) ?? 0;
export async function advanceArchiveRevision(tx) {
  await tx.put(ARCHIVE_REVISION_KEY, (await archiveRevision(tx)) + 1);
}
