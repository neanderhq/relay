import { ROLES, type Role } from '../auth/authorization.ts';

export const EMPLOYEE_HEADERS = ['email', 'name', 'role', 'department', 'site', 'group'] as const;
export type EmployeeRow = { email: string; name: string; role: Role; department?: string; site?: string; group?: string };

function splitLine(line: string) {
  const values: string[] = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const character = line[i];
    if (character === '"' && line[i + 1] === '"' && quoted) { value += '"'; i += 1; continue; }
    if (character === '"') { quoted = !quoted; continue; }
    if (character === ',' && !quoted) { values.push(value.trim()); value = ''; continue; }
    value += character;
  }
  if (quoted) throw new Error('CSV contains an unterminated quoted value');
  values.push(value.trim());
  return values;
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const formulaPattern = /^[=+\-@]/;

export function parseEmployeeCsv(input: string): EmployeeRow[] {
  const lines = input.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim() !== '');
  if (!lines.length) throw new Error('CSV is empty');
  const headers = splitLine(lines[0]).map((header) => header.toLowerCase());
  if (headers.length !== EMPLOYEE_HEADERS.length || headers.some((header, index) => header !== EMPLOYEE_HEADERS[index])) {
    throw new Error(`CSV headers must be: ${EMPLOYEE_HEADERS.join(',')}`);
  }
  const seen = new Set<string>();
  return lines.slice(1).map((line, index) => {
    const values = splitLine(line);
    if (values.length !== headers.length) throw new Error(`CSV row ${index + 2} has the wrong number of columns`);
    if (values.some((value) => formulaPattern.test(value))) throw new Error(`CSV row ${index + 2} contains a formula-like value`);
    const [email, name, role, department, site, group] = values;
    const normalizedEmail = email.toLowerCase();
    if (!emailPattern.test(normalizedEmail)) throw new Error(`CSV row ${index + 2} has an invalid email`);
    if (seen.has(normalizedEmail)) throw new Error(`CSV contains duplicate email: ${normalizedEmail}`);
    seen.add(normalizedEmail);
    if (!ROLES.includes(role as Role)) throw new Error(`CSV row ${index + 2} has an invalid role`);
    if (!name || name.length > 200) throw new Error(`CSV row ${index + 2} has an invalid name`);
    return { email: normalizedEmail, name, role: role as Role, department: department || undefined, site: site || undefined, group: group || undefined };
  });
}
