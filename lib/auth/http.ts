export const SESSION_COOKIE = 'relay_session';
export async function sessionToken(request?: Request) {
  if (request) {
    const cookieHeader = request.headers.get('cookie');
    if (cookieHeader === null) return undefined;
    const value = cookieHeader.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
    if (!value) return undefined;
    try { return decodeURIComponent(value); } catch { return undefined; }
  }
  const { cookies } = await import('next/headers.js');
  return (await cookies()).get(SESSION_COOKIE)?.value;
}
export function setSessionCookie(response: Response, token: string) {
  response.headers.append('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1209600${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
}
export function clearSessionCookie(response: Response) { response.headers.append('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`); }
export function rejectNonJson(request: Request) {
  const mediaType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return Response.json({ error: 'Content-Type must be application/json' }, { status: 415 });
  }
}
export async function jsonBody(request: Request) { try { return await request.json() as Record<string, unknown>; } catch { return null; } }
export function text(value: unknown) { return typeof value === 'string' ? value : ''; }
