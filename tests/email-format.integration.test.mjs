import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { getSql } from '../db/client.ts';
import { tokenDigest } from '../lib/auth/crypto.ts';
import { requestRecovery } from '../lib/auth/service.ts';
import { seal, unseal } from '../lib/jobs/queue.ts';
import { runJobs, providerSend } from '../lib/jobs/worker.ts';
import { queueStaffEmail } from '../lib/mail/service.ts';
import { sendInvitation } from '../lib/people/workflows.ts';
import { fixture } from './integration-support.mjs';

test('uses branded bodies for new mail and keeps legacy provider requests on retry', async (t) => {
  const { sql, companyId, userId, requesterId } = await fixture(t);
  const settings = {
    EMAIL_DISPATCH_ENABLED: '1', EMAIL_FROM: 'relay@example.invalid',
    RESEND_API_KEY: 'fixture-only', RELAY_PUBLIC_URL: 'https://relay.example.test',
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const recipient = 'retained@example.invalid';
  await sql`update users set email=${recipient} where id=${requesterId}`;
  const old = {
    email: recipient, subject: 'Legacy <reply>', text: 'Use the  café projector.\nKeep the original.',
    replyTo: 'desk+legacy@example.invalid', messageId: '<legacy-fixture@example.invalid>',
  };
  const originalProviderBody = JSON.stringify({
    from: 'Relay <relay@example.invalid>', to: [recipient], reply_to: [old.replyTo], subject: old.subject,
    text: 'Relay\n\nLegacy <reply>\n\nUse the  café projector.\nKeep the original.',
    html: '<!doctype html><html><body style="font-family:Arial,sans-serif;color:#1f2937"><p style="font-weight:bold">Relay</p><h1>Legacy &lt;reply&gt;</h1><p>Use the  café projector.<br>Keep the original.</p><small>Sent by Relay.</small></body></html>',
    headers: { 'X-Relay-Loop': 'true', 'Message-ID': old.messageId },
  });
  await sql`insert into delivery_jobs(company_id,kind,event_key,payload,status,attempts,next_at)
    values(${companyId},'ticket_reply','legacy-format',${seal(old)},'retry',1,now()-interval '1 second'),
    (${companyId},'ticket_reply','legacy-uncertain',${seal(old)},'processing',0,now()-interval '1 second')`;

  const authored = 'Hi Ren,\n\nUse <the spare> in Düsseldorf.  Thank you.\nhttps://example.invalid/' + 'a'.repeat(260);
  await queueStaffEmail(companyId, userId, 'it_manager', {
    userId: requesterId, subject: 'Original <subject> & detail', body: authored, idempotencyKey: 'authored-format',
  });
  const invitation = await sendInvitation(companyId, userId, 'it_manager', 'invite@example.invalid', 'requester');
  await requestRecovery(recipient);

  const submissions = new Map();
  const transport = async (_url, request) => {
    const key = request.headers['idempotency-key'];
    assert.ok(!submissions.has(key));
    submissions.set(key, request.body);
    if (key === 'legacy-format' && request.body !== originalProviderBody) {
      return Response.json({ message: 'A different request was submitted under this key' }, { status: 409 });
    }
    return Response.json({ id: key === 'legacy-format' ? 'first-provider-id' : 'new-fixture-id' });
  };
  const workers = await Promise.all([runJobs(transport, companyId), runJobs(transport, companyId)]);
  assert.equal(workers.reduce((sum, row) => sum + row.delivered, 0), 4);
  assert.equal(submissions.get('legacy-format'), originalProviderBody);
  assert.equal(submissions.has('legacy-uncertain'), false);
  const [uncertain] = await sql`select status,attempts from delivery_jobs where company_id=${companyId} and event_key='legacy-uncertain'`;
  assert.deepEqual(uncertain, { status: 'uncertain', attempts: 0 });

  const authoredBody = JSON.parse(submissions.get('authored-format'));
  assert.equal(authoredBody.subject, 'Original <subject> & detail');
  assert.equal(authoredBody.text, 'Relay\n\n' + authoredBody.subject + '\n\n' + authored);
  assert.match(authoredBody.html, /Original &lt;subject&gt; &amp; detail/);
  assert.match(authoredBody.html, /Hi Ren,<br><br>Use &lt;the spare&gt; in Düsseldorf\.  Thank you\./);
  assert.doesNotMatch(authoredBody.html, /<a href=/);

  const jobs = await sql`select kind,payload,event_key from delivery_jobs where company_id=${companyId} and kind in ('invitation','password_reset')`;
  assert.equal(jobs.length, 2);
  for (const job of jobs) {
    const stored = unseal(job.payload);
    assert.equal(stored.emailFormat, 2);
    const action = new URL(stored.actionUrl);
    assert.equal(action.origin, settings.RELAY_PUBLIC_URL);
    const sent = JSON.parse(submissions.get(job.event_key));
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

  let unsafeActionMail;
  await providerSend({ emailFormat: 2, email: recipient, subject: 'Fixture', text: 'Visit https://example.invalid',
    actionUrl: 'javascript:void(0)', actionLabel: 'Invalid fixture' }, 'blocked-action', async (_url, request) => {
    unsafeActionMail = JSON.parse(request.body);
    return Response.json({ id: 'fixture' });
  });
  assert.doesNotMatch(unsafeActionMail.html, /<a\b/i);
  assert.doesNotMatch(unsafeActionMail.text, /javascript:/i);
});

after(() => getSql().end());
