import { and, eq } from 'drizzle-orm';
import type { DatabaseExecutor } from '../../db/client.ts';
import { memberships, users } from '../../db/schema.ts';
import type { Role } from '../auth/authorization.ts';
import { ValidationError } from '../validation.ts';

export const STAFF_ROLES: Role[] = ['admin', 'it_manager', 'technician'];

// Owners and reviewers of IT records must be active IT staff in the same company.
export async function assertActiveStaff(tx: DatabaseExecutor, companyId: string, userId: string, label: string) {
  const [row] = await tx.select({ role: memberships.role }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId), eq(memberships.active, true), eq(users.active, true)));
  if (!row) throw new ValidationError(`${label} must be an active company member`);
  if (!STAFF_ROLES.includes(row.role)) throw new ValidationError(`${label} must be an IT staff member`);
}
