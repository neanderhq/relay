export async function handler(event) {
  const endpoint = process.env.RELAY_TICK_URL;
  if (!endpoint || typeof event?.token !== 'string' || !/^[a-f0-9]{64}$/.test(event.token)) {
    throw new Error('Relay tick invocation is missing its managed configuration');
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${event.token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Relay jobs tick failed (${response.status})`);
}
