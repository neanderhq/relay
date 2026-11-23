import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '../../db/client.ts';
import { knowledgeArticles } from '../../db/schema.ts';
import { enumValue, optionalDate, optionalString } from '../validation.ts';
import type { Role } from '../auth/authorization.ts';
const staff = ['admin','it_manager','technician'];
const clean = (v: unknown, field: string, max = 20000) => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error(`${field} is required`); return v.trim(); };
export function validateArticle(input: Record<string, unknown>) { const visibility=input.visibility; const status=input.status ?? 'draft'; const validVisibility=enumValue(visibility,['employee','it_only']); const validStatus=enumValue(status,['draft','published','archived']); return { title: clean(input.title,'Title',200), body: clean(input.body,'Body'), visibility:validVisibility, status:validStatus, reviewDueAt: optionalDate(input.reviewDueAt) ?? null }; }
export async function createArticle(companyId:string, actorUserId:string, actorRole:Role, input:Record<string, unknown>) { if (!staff.includes(actorRole)) throw new Error('Only IT staff may manage articles'); const v=validateArticle(input); if (v.status==='published' && input.reviewerId && input.reviewerId===actorUserId) throw new Error('Owner cannot review own article'); return getDb().insert(knowledgeArticles).values({companyId,ownerId:actorUserId,reviewerId:optionalString(input.reviewerId)??null,...v,publishedAt:v.status==='published'?new Date():null}).returning(); }
export async function listArticles(companyId:string, actorRole:Role, status?:string) { const internal=staff.includes(actorRole); return getDb().select().from(knowledgeArticles).where(and(eq(knowledgeArticles.companyId,companyId), internal&&status?eq(knowledgeArticles.status,status):eq(knowledgeArticles.status,'published'), internal?undefined:eq(knowledgeArticles.visibility,'employee'))).orderBy(asc(knowledgeArticles.title)); }
export function canPublish(ownerId:string, reviewerId:string|null, actorUserId:string, actorRole:Role) { return staff.includes(actorRole) && actorUserId !== ownerId && reviewerId === actorUserId; }
