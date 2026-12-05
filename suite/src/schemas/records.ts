/** Zod schemas for the sensitive (sealed) part of each record. */
import { z } from 'zod';

/** ISO calendar date YYYY-MM-DD, or empty. */
export const IsoDate = z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]);

export const CustomFieldSchema = z.object({
  key: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(120),
  type: z.enum(['text', 'date', 'number']),
  value: z.string().max(5000),
});
export type CustomField = z.infer<typeof CustomFieldSchema>;

export const ClientDataSchema = z.object({
  displayName: z.string().trim().min(1).max(200),
  /** Full name exactly as written in the source or passport. */
  fullName: z.string().max(300).optional(),
  givenName: z.string().max(200).optional(),
  familyName: z.string().max(200).optional(),
  birthDate: IsoDate.optional(),
  nationality: z.string().max(100).optional(),
  passportNumber: z.string().max(40).optional(),
  passportExpiry: IsoDate.optional(),
  email: z.string().max(320).optional(),
  phone: z.string().max(64).optional(),
  address: z.string().max(1000).optional(),
  education: z.string().max(2000).optional(),
  program: z.string().max(200).optional(),
  country: z.string().max(100).optional(),
  notes: z.string().max(20_000).optional(),
  custom: z.array(CustomFieldSchema).max(100).optional(),
  /**
   * Original values as they appeared in an import, keyed by canonical field,
   * kept separately from the normalized values above (spec §3).
   */
  originals: z.record(z.string(), z.string().max(5000)).optional(),
});
export type ClientData = z.infer<typeof ClientDataSchema>;

export const ChecklistItemSchema = z.object({
  id: z.string(),
  label: z.string().max(300),
  done: z.boolean(),
});
export type ChecklistItem = z.infer<typeof ChecklistItemSchema>;

export const CaseDataSchema = z.object({
  institution: z.string().trim().min(1).max(300),
  title: z.string().max(300).optional(),
  portalUrl: z.string().max(2048).optional(),
  reference: z.string().max(200).optional(),
  checklist: z.array(ChecklistItemSchema).default([]),
  notes: z.string().max(20_000).optional(),
});
export type CaseData = z.infer<typeof CaseDataSchema>;

export const TaskDataSchema = z.object({
  title: z.string().trim().min(1).max(500),
  notes: z.string().max(5000).optional(),
});
export type TaskData = z.infer<typeof TaskDataSchema>;

/** Canonical client fields that import and copy work with (spec §4.3). */
export const CANONICAL_FIELDS = [
  { key: 'fullName', label: 'Full name', group: 'Personal', kind: 'text' },
  { key: 'givenName', label: 'Given name', group: 'Personal', kind: 'text' },
  { key: 'familyName', label: 'Family name', group: 'Personal', kind: 'text' },
  { key: 'birthDate', label: 'Date of birth', group: 'Personal', kind: 'date' },
  { key: 'nationality', label: 'Nationality', group: 'Personal', kind: 'text' },
  { key: 'passportNumber', label: 'Passport number', group: 'Passport', kind: 'secret' },
  { key: 'passportExpiry', label: 'Passport expiry', group: 'Passport', kind: 'date' },
  { key: 'email', label: 'Email', group: 'Contact', kind: 'text' },
  { key: 'phone', label: 'Phone', group: 'Contact', kind: 'text' },
  { key: 'address', label: 'Address', group: 'Contact', kind: 'text' },
  { key: 'education', label: 'Education', group: 'Education', kind: 'text' },
  { key: 'program', label: 'Program', group: 'Education', kind: 'text' },
  { key: 'country', label: 'Destination country', group: 'Education', kind: 'text' },
] as const;
export type CanonicalKey = (typeof CANONICAL_FIELDS)[number]['key'];
export const FIELD_GROUPS = ['Personal', 'Passport', 'Contact', 'Education', 'Custom'] as const;
