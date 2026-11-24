import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAssetCsv, parseAssetCsv, validateAssetInput } from '../lib/assets/service.ts';
import { canTransitionChange, validateChangePlans } from '../lib/changes/service.ts';

test('asset validation and CSV import reject unsafe or duplicate-shaped input', () => {
  assert.deepEqual(validateAssetInput({ assetTag: 'LT-1', type: 'equipment', name: 'Laptop' }).assetTag, 'LT-1');
  assert.throws(() => validateAssetInput({ assetTag: '=BAD', type: 'equipment', name: 'Laptop' }), /unsafe/);
  assert.deepEqual(parseAssetCsv('assetTag,type,name\nLT-2,equipment,Desk'), [{ assetTag: 'LT-2', type: 'equipment', name: 'Desk' }]);
  assert.deepEqual(parseAssetCsv('assetTag,type,name\r\nLT-2,equipment,"Desk, floor 2"\r\nLT-3,equipment,"Desk\nwith shelf"'), [{ assetTag: 'LT-2', type: 'equipment', name: 'Desk, floor 2' }, { assetTag: 'LT-3', type: 'equipment', name: 'Desk\nwith shelf' }]);
  assert.throws(() => parseAssetCsv('assetTag,type,name\nLT-2,equipment,=CMD'), /formula-like/);
});

test('asset export uses BOM, CRLF, quoting and formula guards', async () => {
  const csv = formatAssetCsv([{ assetTag: '=1+1', name: 'Desk, "large"', type: 'equipment' }]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, /\r\n/);
  assert.match(csv, /"'=1\+1"/);
  assert.match(csv, /"Desk, ""large"""/);
  assert.doesNotMatch(csv, /(?<!\r)\n/);
});

test('change plans validate risk and transitions enforce approval order', () => {
  assert.equal(validateChangePlans({ risk: 3, implementationPlan: 'do', testPlan: 'test', rollbackPlan: 'undo' }).risk, 3);
  assert.throws(() => validateChangePlans({ risk: 6, implementationPlan: 'do', testPlan: 'test', rollbackPlan: 'undo' }), /Risk/);
  assert.equal(canTransitionChange('draft', 'pending_approval', 'pending'), true);
  assert.equal(canTransitionChange('pending_approval', 'approved', 'approved'), true);
  assert.equal(canTransitionChange('approved', 'implementing', 'approved'), false);
});
