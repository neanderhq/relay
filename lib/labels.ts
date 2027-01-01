// Turn stored keys such as `startDate` or `service_owner` into sentence-case labels.
export function sentenceLabel(key: string): string {
  const words = key.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim();
  return words ? words[0].toUpperCase() + words.slice(1) : words;
}

const roles: Record<string, string> = { requester: 'Employee', approver: 'Approver', technician: 'Technician', it_manager: 'IT manager', admin: 'Administrator' };
export const roleName = (role?: string) => roles[role ?? ''] ?? 'Member';
