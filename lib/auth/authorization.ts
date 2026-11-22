export const ROLES = ['admin', 'it_manager', 'technician', 'requester', 'approver'] as const;
export type Role = typeof ROLES[number];
export type MembershipContext = { userId: string; companyId: string; role: Role; active: boolean; userActive: boolean };

export function can(context: MembershipContext | null, required: Role | Role[]) {
  if (!context || !context.active || !context.userActive) return false;
  const roles = Array.isArray(required) ? required : [required];
  return roles.includes(context.role);
}

export function sameCompany(context: MembershipContext | null, companyId: string) {
  return Boolean(context && context.active && context.userActive && context.companyId === companyId);
}

export function sessionIsValid(session: { revokedAt: Date | null; expiresAt: Date; createdAt: Date }, user: { active: boolean; passwordChangedAt: Date }) {
  return !session.revokedAt && session.expiresAt > new Date() && user.active && user.passwordChangedAt <= session.createdAt;
}

export function safeUser(user: { id: string; email: string; name: string; active: boolean }, membership: { companyId: string; role: Role }) {
  return { id: user.id, email: user.email, name: user.name, active: user.active, companyId: membership.companyId, role: membership.role };
}
