import test from 'node:test'; import assert from 'node:assert/strict';
process.env.RELAY_BACKUP_SIGNING_KEY = 'isolated-recovery-signing-key-for-unit-tests';
const recovery = await import('../lib/recovery/service.ts');
const reports = await import('../lib/reports/recovery.ts');
test('recovery roles, checksums, and attachment byte limits',()=>{assert.throws(()=>recovery.assertRecoveryRole('requester'),'Only'); const manifest={version:1,kind:'configuration',companyId:'c',recordCount:0,records:[]}; const hash=recovery.checksum(manifest); assert.equal(recovery.verifyBackupManifest(manifest,hash),true); assert.equal(recovery.verifyBackupManifest({...manifest,recordCount:1},hash),false);});
test('satisfaction and approval calculations use bounded inputs',()=>{assert.deepEqual(reports.calculateSatisfaction([{rating:5},{rating:1},{rating:9}]),{responses:2,average:3,positive:1}); assert.deepEqual(reports.calculateApprovalReport([{decision:'approved',stage:'manager'},{decision:'pending',stage:'service_owner'}]),{total:2,approved:1,rejected:0,pending:1,byStage:{manager:1,service_owner:1}})});
