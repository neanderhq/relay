export type DraftFields = Record<string, string>;

export function getDraftStorage(kind: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    return window[kind];
  } catch {
    return null;
  }
}

export function draftStorageKey(userId: string, ticketId: string) {
  return `relay:draft:${userId}:${ticketId}`;
}

export function catalogDraftStorageKey(userId: string, itemType: string) {
  return draftStorageKey(userId, `catalog:${itemType}`);
}

export function readCatalogDraft(storage: Pick<Storage, 'getItem'> | null, userId: string, itemType: string) {
  return readDraft(storage, catalogDraftStorageKey(userId, itemType));
}

export function writeCatalogDraft(storage: Pick<Storage, 'setItem'> | null, userId: string, itemType: string, fields: DraftFields) {
  writeDraft(storage, catalogDraftStorageKey(userId, itemType), fields);
}

export function readDraft(storage: Pick<Storage, 'getItem'> | null, key: string): DraftFields {
  try { const value: unknown = JSON.parse(storage?.getItem(key) ?? '{}'); if (!value || typeof value !== 'object' || Array.isArray(value)) return {}; return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')); } catch { return {}; }
}

export function writeDraft(storage: Pick<Storage, 'setItem'> | null, key: string, fields: DraftFields) {
  try { storage?.setItem(key, JSON.stringify(fields)); } catch { /* Storage can be disabled or full. */ }
}

export function clearDraft(storage: Pick<Storage, 'removeItem'> | null, key: string) {
  try { storage?.removeItem(key); } catch { /* A later visit can retry cleanup. */ }
}

export function clearDraftAfterResponse(storage: Pick<Storage, 'removeItem'> | null, key: string, status: number) {
  if (status < 200 || status >= 300) return false;
  clearDraft(storage, key);
  return true;
}
