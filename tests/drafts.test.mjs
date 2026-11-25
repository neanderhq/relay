import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogDraftStorageKey, clearDraft, clearDraftAfterResponse, draftStorageKey, readCatalogDraft, readDraft, writeCatalogDraft, writeDraft } from '../lib/drafts.ts';

test('drafts are scoped by user and ticket, survive failures, and clear after success', () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  const key = draftStorageKey('user-1', 'ticket-1');
  assert.notEqual(key, draftStorageKey('user-2', 'ticket-1'));
  assert.notEqual(key, draftStorageKey('user-1', 'ticket-2'));
  writeDraft(storage, key, { subject: 'Need help', description: 'Details' });
  assert.deepEqual(readDraft(storage, key), { subject: 'Need help', description: 'Details' });
  assert.equal(clearDraftAfterResponse(storage, key, 401), false);
  assert.equal(clearDraftAfterResponse(storage, key, 503), false);
  assert.deepEqual(readDraft(storage, key), { subject: 'Need help', description: 'Details' });
  assert.equal(clearDraftAfterResponse(storage, key, 201), true);
  assert.deepEqual(readDraft(storage, key), {});
});

test('storage failures do not interrupt form behavior', () => {
  const broken = { getItem() { throw new Error('disabled'); }, setItem() { throw new Error('full'); }, removeItem() { throw new Error('disabled'); } };
  assert.deepEqual(readDraft(broken, 'draft'), {});
  assert.doesNotThrow(() => writeDraft(broken, 'draft', { value: 'kept in form' }));
  assert.doesNotThrow(() => clearDraft(broken, 'draft'));
  assert.deepEqual(readDraft(null, 'draft'), {});
  assert.doesNotThrow(() => writeDraft(null, 'draft', { value: 'kept in form' }));
  assert.doesNotThrow(() => clearDraft(null, 'draft'));
});

test('catalog selector changes preserve the selected item draft and save by item key', () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const laptopKey = catalogDraftStorageKey('user-1', 'laptop');
  const accessKey = catalogDraftStorageKey('user-1', 'access');
  assert.notEqual(laptopKey, accessKey);
  writeCatalogDraft(storage, 'user-1', 'laptop', { reason: 'Laptop request' });
  writeCatalogDraft(storage, 'user-1', 'access', { reason: 'Existing accessory request' });

  const selectedDraft = readCatalogDraft(storage, 'user-1', 'access');
  assert.deepEqual(selectedDraft, { reason: 'Existing accessory request' });
  assert.deepEqual(readDraft(storage, laptopKey), { reason: 'Laptop request' });
});
