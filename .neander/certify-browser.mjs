import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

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
