type SavedActions = {
  status: string; impact: number; urgency: number; assigneeId?: string | null;
  groupId?: string | null; resolution?: string | null; cancellationReason?: string | null;
  majorIncidentId?: string | null;
};

export function ticketActionValues(ticket: SavedActions) {
  return {
    status: ticket.status, impact: String(ticket.impact), urgency: String(ticket.urgency),
    assigneeId: ticket.assigneeId ?? '', groupId: ticket.groupId ?? '',
    resolution: ticket.resolution ?? '', cancellationReason: ticket.cancellationReason ?? '',
    majorIncidentId: ticket.majorIncidentId ?? '',
  };
}

export type TicketActionValues = ReturnType<typeof ticketActionValues>;

// Blank fields retain the existing API omission/keep behavior, including assignment.
export function ticketActionChanges(values: TicketActionValues) {
  return { ...Object.fromEntries(Object.entries(values).filter(([, value]) => value !== '')),
    impact: Number(values.impact), urgency: Number(values.urgency) };
}

export function hasTicketActionChanges(values: TicketActionValues, ticket: SavedActions) {
  const saved = ticketActionValues(ticket);
  return Object.entries(ticketActionChanges(values)).some(([key, value]) => {
    const previous = saved[key as keyof TicketActionValues];
    // These text fields are trimmed by the ticket service when saved.
    return ['resolution', 'cancellationReason'].includes(key)
      ? String(value).trim() !== previous.trim()
      : String(value) !== previous;
  });
}
