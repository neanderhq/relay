import assert from 'node:assert/strict';

export async function verifyTicketActions(page, check, { origin, companyId, technician }) {
  await verifyResolutionSummary(page, check, { origin, companyId, technician });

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
  await verifyTicketCancellation(page, check, { ticketId: ticket.id, subject });

  await page.context().addCookies(requesterCookies);
  const response = await page.request.get(origin + '/api/tickets/' + ticket.id + scope);
  assert.equal(response.status(), 200, 'Requester opens the cancelled ticket');
  const { ticket: cancelled, messages } = await response.json();
  check('requester-sees-cancellation-without-private-note', cancelled.status === 'cancelled' &&
    cancelled.cancellationReason === 'A spare keyboard is now available' && messages.length === 0);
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

async function verifyTicketCancellation(page, check, { ticketId, subject }) {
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

  await page.goto(ticketPath);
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
