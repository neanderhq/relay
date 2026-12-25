import assert from 'node:assert/strict';

export async function verifyTicketLifecycle(page, check, { origin, companyId, technician }) {
  const headers = { origin };
  const scope = '?companyId=' + companyId;
  const subject = 'Fictional meeting room display incident';
  const resolution = 'Replaced the display cable and confirmed the picture is stable.';
  const created = await page.request.post(origin + '/api/tickets' + scope, {
    headers,
    data: { type: 'incident', subject, description: 'The meeting room display flickers.', impact: 2, urgency: 2 },
  });
  assert.equal(created.status(), 201, 'Requester creates a fictional incident');
  const { ticket } = await created.json();
  const detailPath = '/tickets/' + ticket.id;
  const apiPath = '/api' + detailPath;
  const apiUrl = origin + apiPath + scope;
  const heading = page.getByRole('heading', { name: subject, exact: true });
  const status = page.getByRole('combobox', { name: 'Status', exact: true });
  const save = page.getByRole('button', { name: 'Save ticket', exact: true });
  const confirmation = page.getByRole('status');
  const guidance = page.locator('#ticket-status-help');
  const closeNext = page.locator('#ticket-close-next');

  async function readTicket() {
    const response = await page.request.get(apiUrl);
    assert.equal(response.status(), 200, 'Read the persisted ticket');
    return (await response.json()).ticket;
  }

  async function saveStatus(value, expectedStatus, message) {
    await status.selectOption(value);
    const [response] = await Promise.all([
      page.waitForResponse((result) => result.request().method() === 'PATCH' && new URL(result.url()).pathname === apiPath),
      save.click(),
    ]);
    assert.equal(response.status(), expectedStatus, 'Save ticket status');
    await confirmation.filter({ hasText: message }).waitFor();
    await save.and(page.locator(':enabled')).waitFor();
  }

  await page.goto(origin + detailPath);
  await heading.waitFor();
  const forbidden = await page.request.patch(apiUrl, {
    headers,
    data: { version: ticket.version, status: 'closed', resolution },
  });
  check('requester-cannot-close', await status.count() === 0 && await save.count() === 0 &&
    forbidden.status() === 403 && (await readTicket()).status === 'open');

  const signedIn = await page.request.post(origin + '/api/auth/sign-in', { headers, data: technician });
  assert.equal(signedIn.status(), 200, 'Technician signs in');
  assert.equal((await signedIn.json()).user.role, 'technician');
  await page.reload();
  await status.waitFor();
  check('status-labels-and-associated-guidance',
    await status.locator('option[value="resolved"]').textContent() === 'Resolved' &&
    await status.locator('option[value="closed"]').textContent() === 'Closed' &&
    (await status.getAttribute('aria-describedby'))?.split(/\s+/).includes('ticket-status-help') === true &&
    await guidance.isVisible() &&
    /Resolved records the fix.*awaiting closure.*Closed completes the ticket/.test(await guidance.innerText()));

  await saveStatus('resolved', 400, 'Resolution details are required');
  check('resolution-required', (await readTicket()).status === 'open');

  await page.locator('textarea[name="resolution"]').fill(resolution);
  await saveStatus('resolved', 200, 'Saved as Resolved.');
  check('resolved-save-shows-separate-closure-step', await closeNext.isVisible() &&
    /select Closed and save/.test(await closeNext.innerText()));

  await page.reload();
  await status.waitFor();
  const resolved = await readTicket();
  check('resolved-persists-without-closure', resolved.status === 'resolved' &&
    resolved.resolution === resolution && Boolean(resolved.resolvedAt) && resolved.closedAt === null &&
    await status.inputValue() === 'resolved' && await closeNext.isVisible());

  await saveStatus('closed', 200, 'Saved as Closed.');
  await page.reload();
  await status.waitFor();
  const closed = await readTicket();
  check('closed-persists-after-separate-save', closed.status === 'closed' && Boolean(closed.closedAt) &&
    closed.resolvedAt === resolved.resolvedAt && await status.inputValue() === 'closed' && await closeNext.count() === 0);

  await saveStatus('reopened', 200, 'Saved as Reopened.');
  await page.reload();
  await status.waitFor();
  const reopened = await readTicket();
  check('reopened-persists-and-clears-closure', reopened.status === 'reopened' &&
    reopened.resolvedAt === null && reopened.closedAt === null && await status.inputValue() === 'reopened');
}
