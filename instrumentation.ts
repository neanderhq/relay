export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NODE_ENV !== 'production' || process.env.NEXT_PHASE === 'phase-production-build') return;
  const timerKey = Symbol.for('relay.periodic-jobs.timer');
  const runtime = globalThis as typeof globalThis & { [key: symbol]: unknown };
  if (runtime[timerKey]) return;
  const { registerManagedSchedule } = await import('./lib/jobs/schedule.ts');
  try {
    if (await registerManagedSchedule()) {
      runtime[timerKey] = true;
      return;
    }
  } catch {
    console.error('Relay could not register its managed job schedule. Verify the Neander scheduling binding.');
  }
  const { tickSla } = await import('./lib/sla/service.ts');
  const { runJobs } = await import('./lib/jobs/worker.ts');
  const { pollManagedInbox } = await import('./lib/mail/inbox.ts');
  const run = async () => { try { await Promise.all([tickSla().then(() => runJobs()), pollManagedInbox()]); } catch { console.error('Relay periodic job tick failed'); } };
  runtime[timerKey] = setInterval(() => { void run(); }, 60_000);
}
