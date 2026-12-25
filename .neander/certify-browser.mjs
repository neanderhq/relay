import assert from 'node:assert/strict';

async function verifyResolutionSummary(page, check, { origin, companyId, technician }) {
  const scope = '?companyId=' + companyId;
  const subject = 'Fictional spare monitor request';
  const initialSummary = 'Spare monitor available for testing';
  const latestSummary = 'Replacement monitor connected';
  const publicReply = 'The spare monitor is in the meeting room.';
  const privateNote = 'IT staff should collect the faulty monitor.';
  const requesterCookies = await page.context().cookies(origin);
  const post = (path, data) => page.request.post(origin + path, { data, headers: { origin } });
  const created = await post('/api/tickets' + scope, {
    type: 'incident', subject, description: 'An external display is flickering.', impact: 4, urgency: 4,
  });
  assert.equal(created.status(), 201, 'Requester opens a fictional ticket');
  const { ticket } = await created.json();
  const ticketPage = '/tickets/' + ticket.id;
  const ticketApi = '/api' + ticketPage;
  const earlier = await post(ticketApi + '/messages' + scope, { body: publicReply, visibility: 'public' });
  assert.equal(earlier.status(), 201, 'Requester posts a public reply');
  const earlierReply = (await earlier.json()).message;

  const signedIn = await post('/api/auth/sign-in', technician);
  assert.equal(signedIn.status(), 200, 'Technician signs in');
  assert.equal((await signedIn.json()).user.role, 'technician');
  const summary = page.getByRole('textbox', { name: 'Current resolution summary', exact: true });
  const save = page.getByRole('button', { name: 'Save ticket', exact: true });
  const impact = page.getByRole('combobox', { name: 'Impact', exact: true });
  const urgency = page.getByRole('combobox', { name: 'Urgency', exact: true });
  const heading = page.getByRole('heading', { name: subject, exact: true });
  const ticketResponse = (method, path = ticketApi) => (response) =>
    response.request().method() === method && new URL(response.url()).pathname === path;

  async function openTicket(navigate) {
    await navigate();
    await heading.waitFor();
    const response = await page.request.get(origin + ticketApi + scope);
    assert.equal(response.status(), 200, 'Ticket detail loads');
    return response.json();
  }

  async function saveTicket() {
    const [response] = await Promise.all([page.waitForResponse(ticketResponse('PATCH')), save.click()]);
    assert.equal(response.status(), 200, 'Ticket edit saves');
    await save.and(page.locator(':enabled')).waitFor();
  }

  await openTicket(() => page.goto(origin + ticketPage));
  const guidance = page.locator('#resolution-summary-help');
  check('summary-guidance-before-editing',
    await summary.isVisible() && await guidance.isVisible() &&
    await summary.getAttribute('aria-describedby') === 'resolution-summary-help' &&
    /replaces the current summary.*requester can see it.*private note for IT staff only.*public reply the requester can see/s.test(await guidance.innerText()));

  await impact.selectOption('3');
  await urgency.selectOption('2');
  await summary.fill(initialSummary);
  await saveTicket();
  const first = await openTicket(() => page.reload());
  check('first-summary-and-priority-persist',
    await summary.inputValue() === initialSummary && first.ticket.resolution === initialSummary &&
    first.ticket.priority === 'p2' && first.messages.length === 1 && first.messages[0].id === earlierReply.id);

  await summary.fill(latestSummary);
  await saveTicket();
  const second = await openTicket(() => page.reload());
  check('second-summary-replaces-first',
    await summary.inputValue() === latestSummary && second.ticket.resolution === latestSummary &&
    second.messages.length === 1 && second.messages[0].id === earlierReply.id);

  await urgency.selectOption('4');
  await saveTicket();
  const unrelated = await openTicket(() => page.reload());
  check('unrelated-save-keeps-summary-and-conversation',
    await summary.inputValue() === latestSummary && unrelated.ticket.resolution === latestSummary &&
    unrelated.ticket.urgency === 4 && unrelated.ticket.priority === 'p3' &&
    unrelated.messages.length === 1 && unrelated.messages[0].id === earlierReply.id);

  const reply = page.getByRole('textbox', { name: 'Reply', exact: true });
  await reply.fill(privateNote);
  await page.locator('form').filter({ has: reply })
    .getByRole('combobox', { name: 'Visibility', exact: true }).selectOption('private');
  const [noteResponse] = await Promise.all([
    page.waitForResponse(ticketResponse('POST', ticketApi + '/messages')),
    page.getByRole('button', { name: 'Send reply', exact: true }).click(),
  ]);
  assert.equal(noteResponse.status(), 201, 'Technician posts a private note');
  const { message: note } = await noteResponse.json();
  await page.getByText(privateNote, { exact: true }).waitFor();
  const staffView = await openTicket(() => page.reload());
  const noteArticle = page.getByRole('article').filter({ hasText: privateNote });
  const noteDate = noteArticle.locator('time');
  check('staff-see-dated-private-note-and-prior-reply',
    staffView.ticket.resolution === latestSummary && staffView.messages.length === 2 &&
    staffView.messages.some((message) => message.id === earlierReply.id) &&
    staffView.messages.some((message) => message.id === note.id && message.visibility === 'private') &&
    await noteArticle.getByText('Private IT note', { exact: false }).isVisible() &&
    await noteDate.isVisible() && await noteDate.getAttribute('datetime') === note.createdAt &&
    Boolean((await noteDate.innerText()).trim()));

  await page.context().addCookies(requesterCookies);
  const requesterView = await openTicket(() => page.reload());
  check('requester-sees-summary-and-public-reply-only',
    requesterView.ticket.resolution === latestSummary && requesterView.messages.length === 1 &&
    requesterView.messages[0].id === earlierReply.id && requesterView.messages[0].visibility === 'public' &&
    await page.getByText(latestSummary, { exact: false }).isVisible() &&
    await page.getByText(publicReply, { exact: true }).isVisible() &&
    await page.getByText(privateNote, { exact: true }).count() === 0 && await summary.count() === 0);
}

async function verifyTicketLifecycle(page, check, { origin, companyId, technician }) {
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

  await page.getByRole('textbox', { name: 'Current resolution summary', exact: true }).fill(resolution);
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

export async function verifyTicketDetail(page, check, fixtures) {
  await verifyResolutionSummary(page, check, fixtures);
  await verifyTicketLifecycle(page, check, fixtures);
}
