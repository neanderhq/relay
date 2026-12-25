import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { getSql } from '../db/client.ts';
import { tokenDigest } from '../lib/auth/crypto.ts';
import { requestRecovery } from '../lib/auth/service.ts';
import { unseal } from '../lib/jobs/queue.ts';
import { runJobs, prepareMail } from '../lib/jobs/worker.ts';
import { queueStaffEmail } from '../lib/mail/service.ts';
import { sendInvitation } from '../lib/people/workflows.ts';
import { fixture } from './integration-support.mjs';
import { assertSigned, setManagedMailEnv } from './managed-mail-fixture.mjs';

test('uses branded HTML and text with authorized actions for managed mail', async (t) => {
  const { sql, companyId, userId, requesterId } = await fixture(t);
  const origin = 'https://relay.example.test';
  setManagedMailEnv(t, { RELAY_PUBLIC_URL: origin });
  const recipient = 'retained@example.invalid';
  await sql`update users set email=${recipient} where id=${requesterId}`;

  const authored = 'Hi Ren,\n\nUse <the spare> in Düsseldorf.  Thank you.\nhttps://example.invalid/' + 'a'.repeat(260);
  const authoredJob = await queueStaffEmail(companyId, userId, 'it_manager', {
    userId: requesterId, subject: 'Original <subject> & detail', body: authored, idempotencyKey: 'authored-format',
  });
  const invitation = await sendInvitation(companyId, userId, 'it_manager', 'invite@example.invalid', 'requester');
  await requestRecovery(recipient);

  const submissions = new Map();
  const transport = async (_url, request) => {
    const key = assertSigned(request).get('idempotency-key');
    assert.ok(!submissions.has(key));
    submissions.set(key, request.body);
    return Response.json({ status: 'accepted', provider_message_id: 'new-fixture-id' });
  };
  const workers = await Promise.all([runJobs(transport, companyId), runJobs(transport, companyId)]);
  assert.equal(workers.reduce((sum, row) => sum + row.accepted, 0), 3);

  const authoredBody = JSON.parse(submissions.get(authoredJob.id));
  assert.equal(authoredBody.subject, 'Original <subject> & detail');
  assert.equal(authoredBody.text, 'Neander IT Service Desk\n\n' + authoredBody.subject + '\n\n' + authored);
  assert.match(authoredBody.html, /Original &lt;subject&gt; &amp; detail/);
  assert.match(authoredBody.html, /Hi Ren,<br><br>Use &lt;the spare&gt; in Düsseldorf\.  Thank you\./);
  assert.doesNotMatch(authoredBody.html, /<a href=/);

  const jobs = await sql`select id,kind,payload from delivery_jobs where company_id=${companyId} and kind in ('invitation','password_reset')`;
  assert.equal(jobs.length, 2);
  for (const job of jobs) {
    const stored = unseal(job.payload);
    assert.equal(stored.emailFormat, 2);
    const action = new URL(stored.actionUrl);
    assert.equal(action.origin, origin);
    const sent = JSON.parse(submissions.get(job.id));
    assert.deepEqual(sent.to, [job.kind === 'invitation' ? 'invite@example.invalid' : recipient]);
    assert.ok(sent.html.includes('href="' + stored.actionUrl + '"'));
    assert.ok(sent.text.includes(stored.actionLabel + ': ' + stored.actionUrl));
    const token = action.searchParams.get('token');
    assert.ok(token);
    const invitationKind = job.kind === 'invitation';
    const [row] = invitationKind
      ? await sql`select token_hash,extract(epoch from expires_at-created_at)::float as lifetime from invitations where id=${invitation.id}`
      : await sql`select token_hash,extract(epoch from expires_at-created_at)::float as lifetime from recovery_tokens where id=${stored.recoveryId}`;
    assert.equal(tokenDigest(token), row.token_hash);
    assert.equal(action.pathname, invitationKind ? '/invitations/accept' : '/reset');
    const expectedHours = invitationKind ? 48 : 2;
    assert.ok(Math.abs(row.lifetime - expectedHours * 3600) < 5);
    assert.ok(sent.html.includes('expires in ' + expectedHours + ' hours'));
  }

  const { request } = prepareMail({
    emailFormat: 2, email: recipient, subject: 'Fixture', text: 'Visit https://example.invalid',
    actionUrl: 'javascript:void(0)', actionLabel: 'Invalid fixture',
  });
  const unsafeActionMail = JSON.parse(request);
  assert.doesNotMatch(unsafeActionMail.html, /<a\b/i);
  assert.doesNotMatch(unsafeActionMail.text, /javascript:/i);
});

after(() => getSql().end());
