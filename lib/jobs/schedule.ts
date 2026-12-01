import { createHash, createHmac } from 'node:crypto';
import {
  CreateScheduleCommand,
  SchedulerClient,
  UpdateScheduleCommand,
} from '@aws-sdk/client-scheduler';

export function scheduleToken() {
  const key = process.env.JOB_TICK_SECRET;
  const origin = process.env.RELAY_PUBLIC_URL;
  if (!key || key.length < 32 || !origin) return null;
  return createHmac('sha256', key).update(`relay:managed-jobs:${new URL(origin).origin}`).digest('hex');
}

export async function registerManagedSchedule() {
  const group = process.env.AWS_SCHEDULER_GROUP;
  const role = process.env.AWS_SCHEDULER_EXECUTION_ROLE_ARN;
  const functionArn = process.env.RELAY_TICK_FUNCTION_ARN;
  const region = process.env.AWS_REGION;
  if (!group || !role || !functionArn || !region) return false;
  const token = scheduleToken();
  if (!token) return false;

  const suffix = createHash('sha256').update(new URL(process.env.RELAY_PUBLIC_URL!).origin).digest('hex').slice(0, 20);
  const schedule = {
    GroupName: group,
    Name: `relay-jobs-${suffix}`,
    ScheduleExpression: 'rate(1 minute)',
    FlexibleTimeWindow: { Mode: 'OFF' as const },
    State: 'ENABLED' as const,
    Target: {
      Arn: functionArn,
      RoleArn: role,
      Input: JSON.stringify({ token }),
      RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 120 },
    },
  };
  const client = new SchedulerClient({ region, maxAttempts: 1 });
  try {
    try {
      await client.send(new CreateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(8_000) });
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'ConflictException') throw error;
      await client.send(new UpdateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(8_000) });
    }
    return true;
  } finally {
    client.destroy();
  }
}
