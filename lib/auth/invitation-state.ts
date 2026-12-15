import { and, eq } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { DatabaseExecutor } from '../../db/client.ts';
import { peopleAudit } from '../../db/schema.ts';

export const AWAITING_INVITATION = 'person.awaiting_invitation';

export function pendingInvitations(db: DatabaseExecutor, userId: string | AnyPgColumn, companyId?: string | AnyPgColumn) {
  return db.select({ id: peopleAudit.id, companyId: peopleAudit.companyId }).from(peopleAudit).where(and(
    eq(peopleAudit.targetUserId, userId),
    eq(peopleAudit.action, AWAITING_INVITATION),
    companyId === undefined ? undefined : eq(peopleAudit.companyId, companyId),
  ));
}
