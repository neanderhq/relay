import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function verifyRequesterIntake(page, check, { origin }) {
  const ticketResponse = (method, path) => page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === origin && url.pathname === path && response.request().method() === method;
  });
  await page.goto(origin);
  await Promise.all([
    ticketResponse('GET', '/api/tickets/views'),
    page.getByRole('link', { name: 'Submit a request', exact: true }).click(),
  ]);
  await page.waitForURL(`${origin}/tickets#submit-request`);

  const form = page.locator('#submit-request form');
  const type = form.getByRole('combobox', { name: 'Type', exact: true });
  const subject = form.getByRole('textbox', { name: 'Subject', exact: true });
  const details = form.getByRole('textbox', { name: 'Details', exact: true });
  const help = form.locator('#request-type-help');
  const incidentHelp = help.locator('li').first();
  const serviceRequestHelp = help.locator('li').last();
  await type.waitFor();
  check('request-type-guidance-before-entry',
    await type.inputValue() === 'incident' && await subject.inputValue() === '' &&
    await incidentHelp.isVisible() && /Incident.*broken headset/i.test(await incidentHelp.textContent()) &&
    await serviceRequestHelp.isVisible() && /Service request.*new headset/i.test(await serviceRequestHelp.textContent()) &&
    (await type.getAttribute('aria-describedby'))?.split(/\s+/).includes('request-type-help') === true);

  async function submit(expectedType, label, assertion) {
    const title = await subject.inputValue();
    const [response] = await Promise.all([
      ticketResponse('POST', '/api/tickets'),
      form.getByRole('button', { name: 'Submit ticket', exact: true }).click(),
    ]);
    if (response.status() !== 201) {
      check(assertion, false);
      throw new Error(`POST /api/tickets returned ${response.status()}`);
    }
    const { ticket } = await response.json();
    const row = page.locator('.ticketList li').filter({ has: page.getByRole('link', { name: title, exact: true }) });
    await row.waitFor();
    check(assertion, ticket.type === expectedType && (await row.locator('small').textContent()).split(' · ')[0] === label);
  }

  await type.selectOption('incident');
  await subject.fill(`Fictional broken headset ${randomUUID()}`);
  await details.fill('The headset stopped working during a call.');
  await submit('incident', 'Incident', 'broken-headset-is-listed-as-incident');

  await type.selectOption('service_request');
  const newHeadset = `Fictional new headset ${randomUUID()}`;
  await subject.fill(newHeadset);
  const description = 'Please provide a headset for a new starter.';
  await details.fill(description);
  await Promise.all([ticketResponse('GET', '/api/tickets/views'), page.reload()]);
  check('service-request-selection-restored',
    await type.inputValue() === 'service_request' && await subject.inputValue() === newHeadset &&
    await details.inputValue() === description);
  await submit('service_request', 'Service request', 'new-headset-is-listed-as-service-request');
}

export async function verifyServiceRequestAssignment(page, check, {
  origin, technician, technicianId, technicianName, groupId, groupName, enableRouting,
}) {
  const waitForResponse = (method, path) => page.waitForResponse(response =>
    response.request().method() === method && new URL(response.url()).pathname === path);
  const summary = (assignee, group) => page.getByText(`Assignee: ${assignee} · Group: ${group}`, { exact: true });
  const assigneeHelp = page.locator('#ticket-assignee-help');
  const groupHelp = page.locator('#ticket-group-help');
  const saveHelp = page.getByText('Choose any missing assignments below, then select Save ticket.');
  const group = page.getByRole('combobox', { name: 'Group', exact: true });
  const assignee = page.getByRole('combobox', { name: 'Assignee', exact: true });

  async function submitServiceTicket(subject) {
    await Promise.all([
      waitForResponse('GET', '/api/tickets/views'),
      page.goto(`${origin}/tickets#submit-request`),
    ]);
    await page.getByRole('combobox', { name: 'Type', exact: true }).selectOption('service_request');
    await page.getByRole('textbox', { name: 'Subject', exact: true }).fill(subject);
    await page.getByRole('textbox', { name: 'Details', exact: true }).fill('Spare equipment for a fictional team.');
    const [response] = await Promise.all([
      waitForResponse('POST', '/api/tickets'),
      page.getByRole('button', { name: 'Submit ticket', exact: true }).click(),
    ]);
    assert.equal(response.status(), 201, 'Submit a service ticket');
    const { ticket } = await response.json();
    await page.getByRole('link', { name: subject, exact: true }).waitFor();
    assert.equal(ticket.type, 'service_request');
    return ticket;
  }

  const ticket = await submitServiceTicket(`Fictional spare monitor ${randomUUID()}`);
  const ticketPath = `/tickets/${ticket.id}`;
  await page.getByRole('link', { name: 'service catalog', exact: true }).click();
  await page.getByRole('textbox', { name: 'Preferred model', exact: true }).fill('Fictional laptop for a shared desk');
  await page.getByLabel('Needed by', { exact: true }).fill(new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
  await page.getByRole('textbox', { name: 'Business reason', exact: true }).fill('Equipment for a fictional training session');
  const [submitted] = await Promise.all([
    waitForResponse('POST', '/api/catalog'),
    page.getByRole('button', { name: 'Submit for approval', exact: true }).click(),
  ]);
  assert.equal(submitted.status(), 201, 'Submit a catalog approval');
  const { request } = await submitted.json();
  const catalogRow = page.locator('li').filter({ has: page.locator(`a[href="/catalog/${request.id}"]`) });
  const catalogHeader = page.locator('main > header');
  await catalogRow.waitFor();
  check('catalog-approval-tracked-separately',
    request.status === 'pending_approval' &&
    (await catalogRow.textContent()).includes('pending approval') &&
    await catalogHeader.getByRole('link', { name: 'My requests', exact: true }).getAttribute('href') === '#my-requests' &&
    await catalogHeader.getByRole('link', { name: 'Tickets', exact: true }).getAttribute('href') === '/tickets');

  await page.goto(origin + ticketPath);
  await summary('Unassigned', 'No group').waitFor();
  check('requester-sees-no-staff-assignment-guidance',
    await group.count() === 0 && await assignee.count() === 0 && await saveHelp.count() === 0);

  await enableRouting();
  const routed = await submitServiceTicket(`Fictional routed service request ${randomUUID()}`);
  const signIn = await page.request.post(`${origin}/api/auth/sign-in`, {
    headers: { origin }, data: technician,
  });
  assert.equal(signIn.status(), 200, 'Sign in as the fictional technician');
  assert.equal((await signIn.json()).user.role, 'technician');

  await page.goto(`${origin}/tickets/${routed.id}`);
  await summary(technicianName, 'No group').waitFor();
  check('matched-rule-leaves-only-group-guidance',
    routed.assigneeId === technicianId &&
    await groupHelp.isVisible() && await assigneeHelp.count() === 0);

  await page.goto(origin + ticketPath);
  await summary('Unassigned', 'No group').waitFor();
  check('no-rule-shows-both-manual-assignment-steps',
    ticket.assigneeId === null &&
    await saveHelp.isVisible() && await groupHelp.isVisible() && await assigneeHelp.isVisible() &&
    await group.getAttribute('aria-describedby') === 'ticket-group-help' &&
    await assignee.getAttribute('aria-describedby') === 'ticket-assignee-help');

  await group.selectOption(groupId);
  await assignee.selectOption(technicianId);
  const [save] = await Promise.all([
    waitForResponse('PATCH', `/api${ticketPath}`),
    page.getByRole('button', { name: 'Save ticket', exact: true }).click(),
  ]);
  assert.equal(save.status(), 200, 'Save the manual assignment');
  await summary(technicianName, groupName).waitFor();
  await page.reload();
  await summary(technicianName, groupName).waitFor();
  check('manual-assignment-persists-after-reload',
    await group.inputValue() === groupId && await assignee.inputValue() === technicianId &&
    await groupHelp.count() === 0 && await assigneeHelp.count() === 0 && await saveHelp.count() === 0);
}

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
  const requesterCookies = await page.context().cookies(origin);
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
  const displayedStatus = page.locator('.ticketWorkspace > h1 + p');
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
    await status.inputValue() === 'resolved' && await closeNext.isVisible() &&
    (await displayedStatus.innerText()).endsWith(' · Resolved'));

  await saveStatus('closed', 200, 'Saved as Closed.');
  await page.reload();
  await status.waitFor();
  const closed = await readTicket();
  check('closed-persists-after-separate-save', closed.status === 'closed' && Boolean(closed.closedAt) &&
    closed.resolvedAt === resolved.resolvedAt && await status.inputValue() === 'closed' && await closeNext.count() === 0 &&
    (await displayedStatus.innerText()).endsWith(' · Closed'));

  await saveStatus('reopened', 200, 'Saved as Reopened.');
  await page.reload();
  await status.waitFor();
  const reopened = await readTicket();
  check('reopened-persists-and-clears-closure', reopened.status === 'reopened' &&
    reopened.resolvedAt === null && reopened.closedAt === null && await status.inputValue() === 'reopened' &&
    (await displayedStatus.innerText()).endsWith(' · Reopened'));
  await page.context().addCookies(requesterCookies);
}

async function verifyServiceRequestCancellation(page, check, { origin, companyId, technician }) {
  const requesterCookies = await page.context().cookies(origin);
  const scope = '?companyId=' + companyId;
  const subject = 'Fictional spare keyboard request';
  const created = await page.request.post(origin + '/api/tickets' + scope, {
    headers: { origin },
    data: { type: 'service_request', subject, description: 'A spare is needed for the meeting room.', impact: 4, urgency: 4 },
  });
  assert.equal(created.status(), 201, 'Requester opens a fictional service request');
  const { ticket } = await created.json();

  const signedIn = await page.request.post(origin + '/api/auth/sign-in', { headers: { origin }, data: technician });
  assert.equal(signedIn.status(), 200, 'Technician signs in to cancel the service request');
  assert.equal((await signedIn.json()).user.role, 'technician');
  await verifyTicketCancellation(page, check, { origin, ticketId: ticket.id, subject });

  await page.context().addCookies(requesterCookies);
  const response = await page.request.get(origin + '/api/tickets/' + ticket.id + scope);
  assert.equal(response.status(), 200, 'Requester opens the cancelled ticket');
  const { ticket: cancelled, messages } = await response.json();
  check('requester-sees-cancellation-without-private-note', cancelled.status === 'cancelled' &&
    cancelled.cancellationReason === 'A spare keyboard is now available' && messages.length === 0);
}

async function verifyTicketCancellation(page, check, { origin, ticketId, subject }) {
  const ticketPath = `/tickets/${ticketId}`;
  const heading = page.getByRole('heading', { name: subject, exact: true });
  const status = page.getByRole('combobox', { name: 'Status', exact: true });
  const urgency = page.getByRole('combobox', { name: 'Urgency', exact: true });
  const reason = page.getByLabel('Cancellation reason', { exact: true });
  const save = page.getByRole('button', { name: 'Save ticket', exact: true });
  const explanation = 'A spare keyboard is now available';
  const ticketResponse = (method) => (response) =>
    response.request().method() === method && new URL(response.url()).pathname === `/api${ticketPath}`;

  async function saveTicket() {
    const [response] = await Promise.all([
      page.waitForResponse(ticketResponse('PATCH')),
      save.click(),
    ]);
    await save.and(page.locator(':enabled')).waitFor();
    return response;
  }

  await page.goto(origin + ticketPath);
  await heading.waitFor();
  check('open-ticket-guidance', await reason.count() === 0 &&
    await page.getByText('Select Cancelled to enter a required cancellation reason.').isVisible() &&
    await page.getByText('For dated priority context, add a private note in Conversation.').isVisible());

  await urgency.selectOption('3');
  const openSave = await saveTicket();
  const { ticket: openTicket } = await openSave.json();
  await page.reload();
  await heading.waitFor();
  check('open-priority-edit-persists', openSave.ok() && openTicket?.priority === 'p3' &&
    openTicket.cancellationReason === null && !('cancellationReason' in openSave.request().postDataJSON()) &&
    await status.inputValue() === 'open' && await urgency.inputValue() === '3');

  const note = 'Priority adjusted after checking spare keyboard stock.';
  const reply = page.getByRole('textbox', { name: 'Reply', exact: true });
  const replyForm = page.locator('form').filter({ has: reply });
  const sendReply = replyForm.getByRole('button', { name: 'Send reply', exact: true });
  await reply.fill(note);
  await replyForm.getByRole('combobox', { name: 'Visibility', exact: true }).selectOption('private');
  const [noteResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api${ticketPath}/messages`),
    sendReply.click(),
  ]);
  const { message } = await noteResponse.json();
  await sendReply.and(page.locator(':enabled')).waitFor();
  await page.reload();
  await heading.waitFor();
  const savedNote = page.locator('article').filter({ hasText: note });
  const timestamp = savedNote.locator('time');
  const expectedDate = await page.evaluate((createdAt) => new Date(createdAt).toLocaleString(), message?.createdAt);
  check('private-note-shows-saved-date', noteResponse.status() === 201 && message?.visibility === 'private' &&
    await savedNote.getByText('Private IT note', { exact: false }).isVisible() && await timestamp.isVisible() &&
    await timestamp.getAttribute('datetime') === message.createdAt && await timestamp.innerText() === expectedDate);

  await status.selectOption('cancelled');
  await reason.fill(explanation);
  page.once('dialog', (dialog) => dialog.dismiss());
  await status.selectOption('open');
  check('declining-discard-keeps-reason', await status.inputValue() === 'cancelled' && await reason.inputValue() === explanation);

  page.once('dialog', (dialog) => dialog.accept());
  await status.selectOption('open');
  check('confirming-discard-hides-reason', await status.inputValue() === 'open' && await reason.count() === 0);
  await status.selectOption('cancelled');
  check('cancellation-requires-a-new-reason', await reason.inputValue() === '' &&
    await reason.evaluate((input) => input.validity.valueMissing));
  await reason.fill('   ');
  check('whitespace-is-not-a-reason', await reason.evaluate((input) => !input.validity.valid));

  await reason.fill(explanation);
  const cancelSave = await saveTicket();
  const [reload] = await Promise.all([page.waitForResponse(ticketResponse('GET')), page.reload()]);
  const { ticket: cancelledTicket } = await reload.json();
  await heading.waitFor();
  check('cancellation-and-reason-persist', cancelSave.ok() && reload.ok() && cancelledTicket?.status === 'cancelled' &&
    cancelledTicket.cancellationReason === explanation && await status.inputValue() === 'cancelled');
}

export async function verifyTicketDetail(page, check, fixtures) {
  await verifyResolutionSummary(page, check, fixtures);
  await verifyTicketLifecycle(page, check, fixtures);
  await verifyServiceRequestCancellation(page, check, fixtures);
}
