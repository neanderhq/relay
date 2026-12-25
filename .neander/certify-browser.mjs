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
    await subject.inputValue() === '' &&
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
  await details.fill('Please provide a headset for a new starter.');
  await Promise.all([ticketResponse('GET', '/api/tickets/views'), page.reload()]);
  check('service-request-selection-restored',
    await type.inputValue() === 'service_request' && await subject.inputValue() === newHeadset);
  await submit('service_request', 'Service request', 'new-headset-is-listed-as-service-request');
}

export async function verifyResolutionSummary(page, check, { origin, companyId, technician }) {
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
