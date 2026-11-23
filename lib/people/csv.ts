import { ROLES, type Role } from '../auth/authorization.ts';
import { parseCsv } from '../csv.ts';
export const EMPLOYEE_HEADERS = ['email', 'name', 'role', 'department', 'site', 'group'] as const;
export type EmployeeRow = { email: string; name: string; role: Role; department?: string; site?: string; group?: string };
export function previewEmployeeCsv(input: string) {
  const records = parseCsv(input.replace(/^\uFEFF/, '')).filter((row) => row.some((value) => value.trim()));
  if (!records.length) throw new Error('CSV is empty');
  const headers = records.shift()!.map((value) => value.trim().toLowerCase());
  if (headers.length !== EMPLOYEE_HEADERS.length || headers.some((value, i) => value !== EMPLOYEE_HEADERS[i])) throw new Error(`CSV headers must be: ${EMPLOYEE_HEADERS.join(',')}`);
  const seen = new Set<string>();
  return records.map((raw, index) => {
    const values = raw.map((value) => value.trim()); const [email, name, role] = values; const errors: string[] = [];
    if (raw.some((value) => /^[\t\r]/.test(value) || /^[=+\-@]/.test(value.trimStart()))) errors.push('Contains a formula-like value');
    if (values.length !== headers.length) errors.push('Wrong number of columns');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? '') || (email?.length ?? 0) > 254) errors.push('Invalid email');
    if (seen.has(email?.toLowerCase())) errors.push(`duplicate email: ${email}`);
    seen.add(email?.toLowerCase()); values[0] = email?.toLowerCase();
    if (!ROLES.includes(role as Role)) errors.push('Invalid role');
    if (!name || name.length > 200) errors.push('Invalid name');
    return { row: index + 2, values, errors };
  });
}
export function parseEmployeeCsv(input: string): EmployeeRow[] {
  return previewEmployeeCsv(input).map(({ row, values, errors }) => {
    if (errors.length) throw new Error(`CSV row ${row}: ${errors.join('; ')}`);
    const [email, name, role, department, site, group] = values;
    return { email, name, role: role as Role, department: department || undefined, site: site || undefined, group: group || undefined };
  });
}
