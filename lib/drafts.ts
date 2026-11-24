export type DraftFields = Record<string, string>;

export function draftStorageKey(userId: string, ticketId: string) {
  return `relay:draft:${userId}:${ticketId}`;
}

export function readDraft(storage: Pick<Storage, 'getItem'>, key: string): DraftFields {
  try { const value: unknown = JSON.parse(storage.getItem(key) ?? '{}'); if (!value || typeof value !== 'object' || Array.isArray(value)) return {}; return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')); } catch { return {}; }
}

export function writeDraft(storage: Pick<Storage, 'setItem'>, key: string, fields: DraftFields) {
  try { storage.setItem(key, JSON.stringify(fields)); } catch { /* Storage can be disabled or full. */ }
}

export function clearDraft(storage: Pick<Storage, 'removeItem'>, key: string) {
  try { storage.removeItem(key); } catch { /* A later visit can retry cleanup. */ }
}

export function clearDraftAfterResponse(storage: Pick<Storage, 'removeItem'>, key: string, status: number) {
  if (status < 200 || status >= 300) return false;
  clearDraft(storage, key);
  return true;
}
