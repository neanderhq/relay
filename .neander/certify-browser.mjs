export async function verifyTicketCancellation(page, check, { ticketId, subject }) {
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
  await reply.fill(note);
  await replyForm.getByRole('combobox', { name: 'Visibility', exact: true }).selectOption('private');
  const [noteResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api${ticketPath}/messages`),
    replyForm.getByRole('button', { name: 'Send reply', exact: true }).click(),
  ]);
  const { message } = await noteResponse.json();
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
