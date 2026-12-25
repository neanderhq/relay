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
