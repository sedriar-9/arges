/** Column-to-field mapping for imports, with header-based suggestions. */
import { CANONICAL_FIELDS, type CanonicalKey } from '../../schemas/records';

export type MappingTarget =
  | { kind: 'ignore' }
  | { kind: 'externalId' }
  | { kind: 'field'; key: CanonicalKey }
  | { kind: 'custom'; label: string; type: 'text' | 'date' | 'number' };

export type ColumnMapping = MappingTarget[];

const SYNONYMS: Record<string, string[]> = {
  externalId: ['id', 'clientid', 'studentid', 'applicantid', 'refid', 'referenceid', 'reference', 'ref', 'fileno', 'filenumber'],
  fullName: ['name', 'fullname', 'studentname', 'applicantname', 'clientname', 'nameaspassport', 'nameasperpassport'],
  givenName: ['firstname', 'givenname', 'givennames', 'forename', 'forenames'],
  familyName: ['lastname', 'surname', 'familyname'],
  birthDate: ['dob', 'dateofbirth', 'birthdate', 'birthday', 'birthdateddmmyyyy'],
  nationality: ['nationality', 'citizenship'],
  passportNumber: ['passport', 'passportno', 'passportnumber', 'passportnum'],
  passportExpiry: ['passportexpiry', 'passportexpirydate', 'passportexpiration', 'passportvalidtill', 'expirydate', 'dateofexpiry'],
  email: ['email', 'emailaddress', 'mail', 'emailid'],
  phone: ['phone', 'phonenumber', 'mobile', 'mobilenumber', 'mobileno', 'contactnumber', 'contactno', 'whatsapp', 'tel', 'telephone'],
  address: ['address', 'postaladdress', 'homeaddress', 'permanentaddress'],
  education: ['education', 'qualification', 'lastqualification', 'highestqualification', 'lastdegree', 'academic'],
  program: ['program', 'programme', 'course', 'subject', 'intendedcourse'],
  country: ['country', 'destination', 'destinationcountry', 'studycountry'],
};

export function normalizeHeader(h: string): string {
  return h.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
}

export function suggestMapping(headers: string[]): ColumnMapping {
  const used = new Set<string>();
  return headers.map((h) => {
    const n = normalizeHeader(h);
    for (const [target, words] of Object.entries(SYNONYMS)) {
      if (used.has(target) || !words.includes(n)) continue;
      used.add(target);
      return target === 'externalId' ? { kind: 'externalId' } : { kind: 'field', key: target as CanonicalKey };
    }
    return { kind: 'ignore' };
  });
}

export interface MappingProblem {
  column?: number;
  message: string;
}

export function validateMapping(mapping: ColumnMapping, headers: string[], opts: { generateIds: boolean }): MappingProblem[] {
  const problems: MappingProblem[] = [];
  const seen = new Map<string, number>();
  mapping.forEach((m, i) => {
    const k = m.kind === 'field' ? m.key : m.kind === 'externalId' ? 'externalId' : m.kind === 'custom' ? `custom:${m.label.trim().toLowerCase()}` : null;
    if (!k) return;
    if (m.kind === 'custom' && !m.label.trim()) problems.push({ column: i, message: `Give column “${headers[i] ?? ''}” a field name.` });
    if (seen.has(k)) problems.push({ column: i, message: `Two columns are mapped to the same field (${fieldLabel(m)}).` });
    seen.set(k, i);
  });
  if (!seen.has('externalId') && !opts.generateIds) problems.push({ message: 'Choose the column that holds the client ID, or let ARGES create IDs.' });
  if (!seen.has('fullName') && !seen.has('givenName') && !seen.has('familyName')) {
    problems.push({ message: 'Map at least one name column (full name, given name or family name).' });
  }
  return problems;
}

export function fieldLabel(m: MappingTarget): string {
  if (m.kind === 'externalId') return 'Client ID';
  if (m.kind === 'custom') return m.label || 'Custom field';
  if (m.kind === 'ignore') return 'Ignore';
  return CANONICAL_FIELDS.find((f) => f.key === m.key)?.label ?? m.key;
}

export function isDateTarget(m: MappingTarget): boolean {
  return (m.kind === 'field' && (m.key === 'birthDate' || m.key === 'passportExpiry')) || (m.kind === 'custom' && m.type === 'date');
}
