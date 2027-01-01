import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasTicketActionChanges, ticketActionChanges, ticketActionValues } from '../lib/tickets/actions.ts';

const saved = { status: 'open', impact: 3, urgency: 3, assigneeId: 'fictional-tech', groupId: 'fictional-group', resolution: 'Existing summary', cancellationReason: null, majorIncidentId: null };

test('Actions compare effective submitted values, including blank omission and normalized text', () => {
  const values = ticketActionValues(saved);
  assert.equal(hasTicketActionChanges(values, saved), false);
  assert.equal(hasTicketActionChanges({ ...values, assigneeId: '', groupId: '', resolution: '' }, saved), false);
  assert.equal(hasTicketActionChanges({ ...values, resolution: ' Existing summary ' }, saved), false);
  for (const [key, value] of Object.entries({ status: 'pending', impact: '2', urgency: '2', assigneeId: 'another-tech', groupId: 'another-group', resolution: 'New summary', cancellationReason: 'Duplicate', majorIncidentId: 'fictional-major' })) {
    assert.equal(hasTicketActionChanges({ ...values, [key]: value }, saved), true, key);
    assert.equal(hasTicketActionChanges({ ...values, [key]: values[key] }, saved), false, `revert ${key}`);
  }
  const changes = ticketActionChanges({ ...values, assigneeId: '', groupId: '' });
  assert.equal('assigneeId' in changes, false);
  assert.equal('groupId' in changes, false);
  assert.equal(changes.impact, 3); assert.equal(changes.urgency, 3);
});
