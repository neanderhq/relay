export function optionalString(value: unknown) {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string') throw new Error('Expected text');
  return value;
}

export function optionalDate(value: unknown) {
  if (value === undefined || value === null) return value;
  if (!(value instanceof Date) && typeof value !== 'string') throw new Error('Invalid date');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('Invalid date');
  return date;
}

export function optionalRecord(value: unknown) {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object');
  const entries: [string, unknown][] = Object.entries(value);
  return Object.fromEntries<unknown>(entries);
}

export function optionalStringRecord(value: unknown) {
  const record = optionalRecord(value);
  if (record == null) return undefined;
  return Object.fromEntries(Object.entries(record).map(([key, entry]) => {
    if (typeof entry !== 'string') throw new Error('Expected text values');
    return [key, entry];
  }));
}

export function enumValue<Value extends string>(value: unknown, values: readonly Value[]): Value {
  const result = values.find((entry) => entry === value);
  if (result === undefined) throw new Error('Invalid value');
  return result;
}

export class ConflictError extends Error {}
export class ForbiddenError extends Error {}
export class NotFoundError extends Error {}
export class ConfigurationError extends Error {}
export class ValidationError extends Error {}

export function errorStatus(error: unknown, fallback = 400) {
  if (error instanceof ValidationError) return 400;
  if (error instanceof ConflictError) return 409;
  if (error instanceof ForbiddenError) return 403;
  if (error instanceof NotFoundError) return 404;
  if (error instanceof ConfigurationError) return 500;
  return fallback;
}
