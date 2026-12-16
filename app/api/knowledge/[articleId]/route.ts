import { jsonBody, sessionToken } from '../../../../lib/auth/http.ts';
import { getSession } from '../../../../lib/auth/service.ts';
import { archiveArticle, editArticle, publishArticle, submitArticleReview } from '../../../../lib/knowledge/service.ts';
import { errorStatus } from '../../../../lib/validation.ts';

export async function PATCH(request: Request, { params }: { params: Promise<{ articleId: string }> }) {
  const companyId = new URL(request.url).searchParams.get('companyId');
  const session = companyId && await getSession(await sessionToken(request), companyId);
  const body = await jsonBody(request);
  if (!session || !companyId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  if (!body) return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  try {
    const { articleId } = await params;
    const article = body.action === 'archive'
      ? await archiveArticle(companyId, session.user.id, session.membership.role, articleId)
      : body.action === 'publish'
      ? await publishArticle(companyId, session.user.id, session.membership.role, articleId, body.version)
      : body.action === 'review'
        ? await submitArticleReview(companyId, session.user.id, session.membership.role, articleId, String(body.reviewerId ?? ''), body.version)
        : await editArticle(companyId, session.user.id, session.membership.role, articleId, body);
    return Response.json({ article });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Unable to update article' }, { status: errorStatus(error) }); }
}

export const dynamic = 'force-dynamic';
