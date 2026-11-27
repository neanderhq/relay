import assert from 'node:assert/strict';
import { test } from 'node:test';
import { businessDueAt, businessMinutesBetween, businessSecondsBetween, calculateSlaProgress, defaultWorkingHours, isWorkingMinute } from '../lib/sla/service.ts';

test('business due times begin inside working hours and skip weekends', () => {
  const due = businessDueAt(new Date('2026-11-20T16:00:00Z'), 2 * 3600, 'UTC', defaultWorkingHours);
  assert.equal(due.toISOString(), '2026-11-23T10:00:00.000Z');
});

test('business time excludes weekends and configured holidays', () => {
  const hours = { ...defaultWorkingHours, '1': [{ start: '09:00', end: '17:00' }] };
  assert.equal(businessSecondsBetween(new Date('2026-11-20T08:00:00Z'), new Date('2026-11-23T18:00:00Z'), { timezone: 'UTC', workingHours: hours }), 16 * 3600);
  assert.equal(businessSecondsBetween(new Date('2026-11-20T08:00:00Z'), new Date('2026-11-23T18:00:00Z'), { timezone: 'UTC', workingHours: hours, holidays: ['2026-11-20'] }), 8 * 3600);
});

test('timezone-aware working minute and allowed pauses are respected', () => {
  const hours = { ...defaultWorkingHours, '1': [{ start: '09:00', end: '17:00' }] };
  assert.equal(isWorkingMinute(new Date('2026-11-23T10:00:00Z'), 'Europe/Rome', hours), true);
  const progress = calculateSlaProgress({ openedAt: new Date('2026-11-23T09:00:00Z'), now: new Date('2026-11-23T17:00:00Z'), lastCalculatedAt: new Date('2026-11-23T09:00:00Z'), status: 'pending', firstResponseElapsedSeconds: 0, resolutionElapsedSeconds: 0, timezone: 'UTC', workingHours: hours, allowedPauseStatuses: ['pending'] });
  assert.equal(progress.increment, 0);
  assert.equal(progress.paused, true);
});

test('response clock stops after a human response while resolution keeps elapsed time', () => {
  const hours = { ...defaultWorkingHours, '1': [{ start: '09:00', end: '17:00' }] };
  const progress = calculateSlaProgress({ openedAt: new Date('2026-11-23T09:00:00Z'), now: new Date('2026-11-23T11:00:00Z'), lastCalculatedAt: new Date('2026-11-23T09:00:00Z'), status: 'open', firstResponseAt: new Date('2026-11-23T10:00:00Z'), firstResponseElapsedSeconds: 3600, resolutionElapsedSeconds: 0, timezone: 'UTC', workingHours: hours, allowedPauseStatuses: ['pending'] });
  assert.equal(progress.firstResponseElapsedSeconds, 3600);
  assert.equal(progress.resolutionElapsedSeconds, 7200);
});

test('SLA progress preserves seconds through consecutive sub-minute accruals', () => {
  const hours = { ...defaultWorkingHours, '1': [{ start: '09:00', end: '17:00' }] };
  const start = new Date('2026-11-23T10:00:00Z');
  const progress = calculateSlaProgress({ openedAt: start, now: new Date('2026-11-23T10:00:30Z'), lastCalculatedAt: start, status: 'open', firstResponseElapsedSeconds: 0, resolutionElapsedSeconds: 0, timezone: 'Europe/Rome', workingHours: hours, allowedPauseStatuses: ['pending'] });
  assert.equal(progress.increment, 30);
  const first = calculateSlaProgress({ openedAt: start, now: new Date('2026-11-23T10:00:40Z'), lastCalculatedAt: start, status: 'open', firstResponseElapsedSeconds: 0, resolutionElapsedSeconds: 0, timezone: 'Europe/Rome', workingHours: hours, allowedPauseStatuses: ['pending'] });
  const second = calculateSlaProgress({ openedAt: start, now: new Date('2026-11-23T10:01:20Z'), lastCalculatedAt: new Date('2026-11-23T10:00:40Z'), status: 'open', firstResponseElapsedSeconds: first.firstResponseElapsedSeconds, resolutionElapsedSeconds: first.resolutionElapsedSeconds, timezone: 'Europe/Rome', workingHours: hours, allowedPauseStatuses: ['pending'] });
  assert.equal(first.increment, 40); assert.equal(second.increment, 40); assert.equal(second.resolutionElapsedSeconds, 80);
});

test('business minute windows use local dates across DST and skip configured holidays', () => {
  const hours = { ...defaultWorkingHours, '1': [{ start: '09:00', end: '17:00' }] };
  assert.equal(businessMinutesBetween(new Date('2026-10-23T15:00:00Z'), new Date('2026-10-26T16:00:00Z'), { timezone: 'Europe/Rome', workingHours: hours }), 480);
  assert.equal(businessMinutesBetween(new Date('2026-10-23T15:00:00Z'), new Date('2026-10-26T16:00:00Z'), { timezone: 'Europe/Rome', workingHours: hours, holidays: ['2026-10-26'] }), 0);
});
