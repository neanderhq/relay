import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { getDb } from '../../db/client.ts';
import { knowledgeArticles, peopleAudit } from '../../db/schema.ts';
import { ConflictError, enumValue, ForbiddenError, NotFoundError, optionalDate } from '../validation.ts';
import type { Role } from '../auth/authorization.ts';
import { assertActiveStaff } from '../people/staff.ts';
const staff = ['admin','it_manager','technician'];
const clean = (v: unknown, field: string, max = 20000) => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error(`${field} is required`); return v.trim(); };
export function validateArticle(input: Record<string, unknown>) { const visibility=input.visibility; const status=input.status ?? 'draft'; const validVisibility=enumValue(visibility,['employee','it_only']); const validStatus=enumValue(status,['draft','review','published','archived']); return { title: clean(input.title,'Title',200), body: clean(input.body,'Body'), visibility:validVisibility, status:validStatus, reviewDueAt: optionalDate(input.reviewDueAt) ?? null }; }
export async function createArticle(companyId:string, actorUserId:string, actorRole:Role, input:Record<string, unknown>) { if (!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may manage articles'); const v=validateArticle({ ...input, status: 'draft' }); return getDb().insert(knowledgeArticles).values({companyId,ownerId:actorUserId,reviewerId:null,...v,publishedAt:null}).returning(); }
export async function editArticle(companyId:string, actorUserId:string, actorRole:Role, id:string, input:Record<string, unknown>) { if(!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may edit articles'); if (!Number.isInteger(input.version)) throw new Error('Article version is required'); const v=validateArticle({...input,status:'draft'}); const [row]=await getDb().update(knowledgeArticles).set({...v,status:'draft',reviewerId:null,publishedAt:null,version:(input.version as number)+1,updatedAt:new Date()}).where(and(eq(knowledgeArticles.companyId,companyId),eq(knowledgeArticles.id,id),eq(knowledgeArticles.ownerId,actorUserId),eq(knowledgeArticles.version,input.version as number))).returning(); if(!row){const exists=(await getDb().select({id:knowledgeArticles.id}).from(knowledgeArticles).where(and(eq(knowledgeArticles.companyId,companyId),eq(knowledgeArticles.id,id),eq(knowledgeArticles.ownerId,actorUserId))))[0];if(exists)throw new ConflictError('Article was changed by someone else; reload before retrying');throw new NotFoundError('Article not found or only the owner may edit it');} return row; }
function requireArticleVersion(version: unknown) {
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > 2_147_483_647) {
    throw new Error('A valid article version is required');
  }
  return version;
}

export async function submitArticleReview(companyId: string, actorUserId: string, actorRole: Role, id: string, reviewerId: string, expectedVersion: unknown) {
  if (!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may request review');
  const version = requireArticleVersion(expectedVersion);
  return getDb().transaction(async (tx) => {
    const ownedArticle = and(
      eq(knowledgeArticles.companyId, companyId),
      eq(knowledgeArticles.id, id),
      eq(knowledgeArticles.ownerId, actorUserId),
    );
    const [article] = await tx.select({ id: knowledgeArticles.id }).from(knowledgeArticles).where(ownedArticle);
    if (!article) throw new NotFoundError('Article not found or only the owner may request review');
    if (reviewerId === actorUserId) throw new Error('Owner cannot review own article');
    await assertActiveStaff(tx, companyId, reviewerId, 'Reviewer');

    const [row] = await tx.update(knowledgeArticles)
      .set({ status: 'review', reviewerId, updatedAt: new Date() })
      .where(and(ownedArticle, eq(knowledgeArticles.status, 'draft'), eq(knowledgeArticles.version, version)))
      .returning();
    if (!row) throw new ConflictError('Article changed. Reload before requesting review.');
    await tx.insert(peopleAudit).values({
      companyId, actorUserId, targetUserId: reviewerId, action: 'knowledge.reviewer_assigned', details: { articleId: id },
    });
    return row;
  });
}

export async function publishArticle(companyId: string, actorUserId: string, actorRole: Role, id: string, expectedVersion: unknown) {
  if (!staff.includes(actorRole)) throw new ForbiddenError('Only IT staff may publish articles');
  const version = requireArticleVersion(expectedVersion);
  const db = getDb();
  const companyArticle = and(
    eq(knowledgeArticles.companyId, companyId),
    eq(knowledgeArticles.id, id),
  );
  const assignedArticle = and(
    companyArticle,
    eq(knowledgeArticles.reviewerId, actorUserId),
    ne(knowledgeArticles.ownerId, actorUserId),
  );
  const [row] = await db.update(knowledgeArticles)
    .set({ status: 'published', publishedAt: new Date(), updatedAt: new Date() })
    .where(and(assignedArticle, eq(knowledgeArticles.status, 'review'), eq(knowledgeArticles.version, version)))
    .returning();
  if (row) return row;

  const [article] = await db.select({
    version: knowledgeArticles.version,
    ownerId: knowledgeArticles.ownerId,
    reviewerId: knowledgeArticles.reviewerId,
  }).from(knowledgeArticles).where(companyArticle);
  if (article && (article.version !== version || canPublish(article.ownerId, article.reviewerId, actorUserId, actorRole))) {
    throw new ConflictError('Article changed. Reload before publishing.');
  }
  throw new Error('Only the assigned independent reviewer may publish');
}
export async function archiveArticle(companyId:string, actorUserId:string, actorRole:Role, id:string) { if(!staff.includes(actorRole))throw new ForbiddenError('Only IT staff may archive articles'); const db=getDb(); const [row]=await db.update(knowledgeArticles).set({status:'archived',reviewerId:null,version:sql`${knowledgeArticles.version} + 1`,updatedAt:new Date()}).where(and(eq(knowledgeArticles.companyId,companyId),eq(knowledgeArticles.id,id),inArray(knowledgeArticles.status,['draft','published']))).returning(); if(row)return row; const exists=(await db.select({id:knowledgeArticles.id}).from(knowledgeArticles).where(and(eq(knowledgeArticles.companyId,companyId),eq(knowledgeArticles.id,id))))[0]; if(exists)throw new ConflictError('Only draft or published articles can be archived'); throw new NotFoundError('Article not found'); }
export async function listArticles(companyId:string, actorRole:Role, status?:string) { const internal=staff.includes(actorRole); return getDb().select().from(knowledgeArticles).where(and(eq(knowledgeArticles.companyId,companyId), internal?(status?eq(knowledgeArticles.status,status):ne(knowledgeArticles.status,'archived')):eq(knowledgeArticles.status,'published'), internal?undefined:eq(knowledgeArticles.visibility,'employee'))).orderBy(asc(knowledgeArticles.title)); }
export function canPublish(ownerId:string, reviewerId:string|null, actorUserId:string, actorRole:Role) { return staff.includes(actorRole) && actorUserId !== ownerId && reviewerId === actorUserId; }
