import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateCatalogFormData } from '../lib/catalog/service.ts';

const form = { schema: { fields: [
  { name: 'reason', label: 'Business reason', required: true, maxLength: 20 },
  { name: 'startDate', label: 'Start date', required: true, maxLength: 10 },
] } };

test('catalog form validation enforces required, bounded, and declared fields', () => {
  assert.deepEqual(validateCatalogFormData(form, { reason: 'Need access', startDate: '2026-12-01' }), { reason: 'Need access', startDate: '2026-12-01' });
  assert.throws(() => validateCatalogFormData(form, { reason: '', startDate: '2026-12-01' }), /Business reason is required/);
  assert.throws(() => validateCatalogFormData(form, { reason: 'Need access', startDate: '2026-12-01', extra: 'nope' }), /Unknown form field/);
  assert.throws(() => validateCatalogFormData(form, { reason: 'This reason is far too long', startDate: '2026-12-01' }), /too long/);
});

test('catalog form validation rejects non-object payloads', () => {
  assert.throws(() => validateCatalogFormData(form, null), /object/);
  assert.throws(() => validateCatalogFormData(form, { reason: 'ok', startDate: 123 }), /must be text/);
});
