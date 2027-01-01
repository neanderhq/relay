import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// The app's choices are buttons that open a list, so they are read and set by their visible text.
async function choose(field, option) {
  await field.click();
  await field.page().getByRole('option', { name: option, exact: true }).click();
}
const levels = { 1: '1 · Critical', 2: '2 · High', 3: '3 · Normal', 4: '4 · Low' };

export async function verifyRequesterIntake(page, check, { origin }) {
  const ticketResponse = (method, path) => page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === origin && url.pathname === path && response.request().method() === method;
  });
  await page.goto(origin);
  await Promise.all([
    ticketResponse('GET', '/api/tickets/views'),
    page.getByRole('link', { name: 'New ticket', exact: true }).click(),
  ]);

  const form = page.getByRole('dialog', { name: 'New ticket', exact: true });
  const type = form.getByRole('combobox', { name: 'Type', exact: true });
  const subject = form.getByRole('textbox', { name: 'Subject', exact: true });
  const details = form.getByRole('textbox', { name: 'Details', exact: true });
  await type.waitFor();
  check('request-type-guidance-before-entry',
    await type.textContent() === 'Incident' && await subject.inputValue() === '' &&
    await form.getByText('Something stopped working, such as a broken headset.').isVisible());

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
    const row = page.getByRole('row').filter({ hasText: title });
    await row.waitFor();
    check(assertion, ticket.type === expectedType && await row.locator('small').textContent() === label);
  }

  await subject.fill(`Fictional broken headset ${randomUUID()}`);
  await details.fill('The headset stopped working during a call.');
  await submit('incident', 'Incident', 'broken-headset-is-listed-as-incident');

  await page.getByRole('button', { name: 'New ticket', exact: true }).click();
  await choose(type, 'Service request');
  await form.getByText('You need something new, such as a headset.').waitFor();
  const newHeadset = `Fictional new headset ${randomUUID()}`;
  await subject.fill(newHeadset);
  const description = 'Please provide a headset for a new starter.';
  await details.fill(description);
  await Promise.all([ticketResponse('GET', '/api/tickets/views'), page.reload()]);
  await page.getByRole('button', { name: 'New ticket', exact: true }).click();
  check('service-request-selection-restored',
    await type.textContent() === 'Service request' && await subject.inputValue() === newHeadset &&
    await details.inputValue() === description);
  await submit('service_request', 'Service request', 'new-headset-is-listed-as-service-request');
}

export async function verifyServiceRequestAssignment(page, check, {
  origin, technician, technicianId, technicianName, groupId, groupName, enableRouting,
}) {
  const waitForResponse = (method, path) => page.waitForResponse(response =>
    response.request().method() === method && new URL(response.url()).pathname === path);
  const group = page.getByRole('combobox', { name: 'Group', exact: true });
  const assignee = page.getByRole('combobox', { name: 'Assignee', exact: true });

  async function submitServiceTicket(subject) {
    await Promise.all([
      waitForResponse('GET', '/api/tickets/views'),
      page.goto(`${origin}/tickets#submit-request`),
    ]);
    await choose(page.getByRole('combobox', { name: 'Type', exact: true }), 'Service request');
    await page.getByRole('textbox', { name: 'Subject', exact: true }).fill(subject);
    await page.getByRole('textbox', { name: 'Details', exact: true }).fill('Spare equipment for a fictional team.');
    const [response] = await Promise.all([
      waitForResponse('POST', '/api/tickets'),
      page.getByRole('button', { name: 'Submit ticket', exact: true }).click(),
    ]);
    assert.equal(response.status(), 201, 'Submit a service ticket');
    const { ticket } = await response.json();
    await page.getByRole('link', { name: subject }).waitFor();
    assert.equal(ticket.type, 'service_request');
    return ticket;
  }

  const ticket = await submitServiceTicket(`Fictional spare monitor ${randomUUID()}`);
  const ticketPath = `/tickets/${ticket.id}`;
  await page.goto(`${origin}/catalog`);
  await page.getByRole('button', { name: 'New request', exact: true }).click();
  await page.getByRole('textbox', { name: 'Preferred model', exact: true }).fill('Fictional laptop for a shared desk');
  await page.getByRole('button', { name: /^Needed by/ }).click();
  const neededBy = page.locator(`[data-day="${new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)}"] button`);
  if (!await neededBy.count()) await page.getByRole('button', { name: /next month/i }).click();
  await neededBy.click();
  await page.getByRole('textbox', { name: 'Business reason', exact: true }).fill('Equipment for a fictional training session');
  const [submitted] = await Promise.all([
    waitForResponse('POST', '/api/catalog'),
    page.getByRole('button', { name: 'Submit for approval', exact: true }).click(),
  ]);
  assert.equal(submitted.status(), 201, 'Submit a catalog approval');
  const { request } = await submitted.json();
  const catalogRow = page.getByRole('row').filter({ has: page.locator(`a[href="/catalog/${request.id}"]`) });
  await catalogRow.waitFor();
  check('catalog-approval-tracked-separately',
    request.status === 'pending_approval' && (await catalogRow.textContent()).includes('Pending approval'));

  await page.goto(origin + ticketPath);
  await page.getByRole('heading', { name: ticket.subject }).waitFor();
  check('requester-sees-no-staff-assignment-controls', await group.count() === 0 && await assignee.count() === 0);

  await enableRouting();
  const routed = await submitServiceTicket(`Fictional routed service request ${randomUUID()}`);
  const signIn = await page.request.post(`${origin}/api/auth/sign-in`, {
    headers: { origin }, data: technician,
  });
  assert.equal(signIn.status(), 200, 'Sign in as the fictional technician');
  assert.equal((await signIn.json()).user.role, 'technician');

  await page.goto(`${origin}/tickets/${routed.id}`);
  await assignee.waitFor();
  check('matched-rule-sets-the-assignee',
    routed.assigneeId === technicianId && await assignee.textContent() === technicianName && await group.textContent() === 'No group');

  await page.goto(origin + ticketPath);
  await assignee.waitFor();
  check('no-rule-leaves-both-assignments-open',
    ticket.assigneeId === null && await assignee.textContent() === 'Unassigned' && await group.textContent() === 'No group');

  await choose(group, groupName);
  await choose(assignee, technicianName);
  const [save] = await Promise.all([
    waitForResponse('PATCH', `/api${ticketPath}`),
    page.getByRole('button', { name: 'Save ticket', exact: true }).click(),
  ]);
  assert.equal(save.status(), 200, 'Save the manual assignment');
  await page.reload();
  await assignee.waitFor();
  check('manual-assignment-persists-after-reload',
    await group.textContent() === groupName && await assignee.textContent() === technicianName);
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
  const summary = page.getByRole('textbox', { name: 'Resolution', exact: true });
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
  check('summary-guidance-before-editing',
    await summary.isVisible() && await page.getByText('The requester can see this. Required to resolve or close.').isVisible());

  await choose(impact, levels[3]);
  await choose(urgency, levels[2]);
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

  await choose(urgency, levels[4]);
  await saveTicket();
  const unrelated = await openTicket(() => page.reload());
  check('unrelated-save-keeps-summary-and-conversation',
    await summary.inputValue() === latestSummary && unrelated.ticket.resolution === latestSummary &&
    unrelated.ticket.urgency === 4 && unrelated.ticket.priority === 'p3' &&
    unrelated.messages.length === 1 && unrelated.messages[0].id === earlierReply.id);

  const reply = page.getByRole('textbox', { name: 'Reply', exact: true });
  await reply.fill(privateNote);
  await page.locator('form').filter({ has: reply })
    .getByRole('combobox', { name: 'Visibility', exact: true }).click();
  await page.getByRole('option', { name: 'Private note', exact: true }).click();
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
  const displayedStatus = page.locator('[data-page-heading] [data-desk-status]');
  const status = page.getByRole('combobox', { name: 'Status', exact: true });
  const save = page.getByRole('button', { name: 'Save ticket', exact: true });
  const confirmation = page.getByRole('status');
  const closeNext = page.getByText('Select Closed to finish the ticket.');

  async function readTicket() {
    const response = await page.request.get(apiUrl);
    assert.equal(response.status(), 200, 'Read the persisted ticket');
    return (await response.json()).ticket;
  }

  async function saveStatus(value, expectedStatus, message) {
    await choose(status, value);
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
  check('ticket-starts-open', await status.textContent() === 'Open');

  const resolutionField = page.getByRole('textbox', { name: 'Resolution', exact: true });
  await choose(status, 'Resolved');
  await save.click();
  check('resolution-required', await resolutionField.evaluate((field) => field.validity.valueMissing) && (await readTicket()).status === 'open');

  await page.getByRole('textbox', { name: 'Resolution', exact: true }).fill(resolution);
  await saveStatus('Resolved', 200, 'Saved as resolved.');
  check('resolved-save-shows-separate-closure-step', await closeNext.isVisible());

  await page.reload();
  await status.waitFor();
  const resolved = await readTicket();
  check('resolved-persists-without-closure', resolved.status === 'resolved' &&
    resolved.resolution === resolution && Boolean(resolved.resolvedAt) && resolved.closedAt === null &&
    await status.textContent() === 'Resolved' && await closeNext.isVisible() &&
    await displayedStatus.innerText() === 'Resolved');

  await saveStatus('Closed', 200, 'Saved as closed.');
  await page.reload();
  await status.waitFor();
  const closed = await readTicket();
  check('closed-persists-after-separate-save', closed.status === 'closed' && Boolean(closed.closedAt) &&
    closed.resolvedAt === resolved.resolvedAt && await status.textContent() === 'Closed' && await closeNext.count() === 0 &&
    await displayedStatus.innerText() === 'Closed');

  await saveStatus('Reopened', 200, 'Saved as reopened.');
  await page.reload();
  await status.waitFor();
  const reopened = await readTicket();
  check('reopened-persists-and-clears-closure', reopened.status === 'reopened' &&
    reopened.resolvedAt === null && reopened.closedAt === null && await status.textContent() === 'Reopened' &&
    await displayedStatus.innerText() === 'Reopened');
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
  check('open-ticket-asks-for-no-reason', await reason.count() === 0);

  await choose(urgency, levels[3]);
  const openSave = await saveTicket();
  const { ticket: openTicket } = await openSave.json();
  await page.reload();
  await heading.waitFor();
  check('open-priority-edit-persists', openSave.ok() && openTicket?.priority === 'p3' &&
    openTicket.cancellationReason === null && !('cancellationReason' in openSave.request().postDataJSON()) &&
    await status.textContent() === 'Open' && await urgency.textContent() === levels[3]);

  const note = 'Priority adjusted after checking spare keyboard stock.';
  const reply = page.getByRole('textbox', { name: 'Reply', exact: true });
  const replyForm = page.locator('form').filter({ has: reply });
  const sendReply = replyForm.getByRole('button', { name: 'Send reply', exact: true });
  await reply.fill(note);
  await replyForm.getByRole('combobox', { name: 'Visibility', exact: true }).click();
  await page.getByRole('option', { name: 'Private note', exact: true }).click();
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
  const expectedDate = await page.evaluate((createdAt) => new Date(createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }), message?.createdAt);
  check('private-note-shows-saved-date', noteResponse.status() === 201 && message?.visibility === 'private' &&
    await savedNote.getByText('Private IT note', { exact: false }).isVisible() && await timestamp.isVisible() &&
    await timestamp.getAttribute('datetime') === message.createdAt && await timestamp.innerText() === expectedDate);

  await choose(status, 'Cancelled');
  check('cancellation-requires-a-reason', await reason.evaluate((input) => input.validity.valueMissing));
  await reason.fill(explanation);
  await choose(status, 'Open');
  check('leaving-cancelled-hides-the-reason', await reason.count() === 0);
  await choose(status, 'Cancelled');
  check('returning-keeps-the-typed-reason', await reason.inputValue() === explanation);
  await reason.fill('   ');
  check('whitespace-is-not-a-reason', await reason.evaluate((input) => !input.validity.valid));

  await reason.fill(explanation);
  const cancelSave = await saveTicket();
  const [reload] = await Promise.all([page.waitForResponse(ticketResponse('GET')), page.reload()]);
  const { ticket: cancelledTicket } = await reload.json();
  await heading.waitFor();
  check('cancellation-and-reason-persist', cancelSave.ok() && reload.ok() && cancelledTicket?.status === 'cancelled' &&
    cancelledTicket.cancellationReason === explanation && await status.textContent() === 'Cancelled');
}

export async function verifyTicketDetail(page, check, fixtures) {
  await verifyResolutionSummary(page, check, fixtures);
  await verifyTicketLifecycle(page, check, fixtures);
  await verifyServiceRequestCancellation(page, check, fixtures);
}
