/** Zod schemas for the sensitive (sealed) part of each record. */
import { z } from 'zod';

export const ClientDataSchema = z.object({
  displayName: z.string().trim().min(1).max(200),
  givenName: z.string().max(200).optional(),
  familyName: z.string().max(200).optional(),
  email: z.string().max(320).optional(),
  phone: z.string().max(64).optional(),
  nationality: z.string().max(100).optional(),
  program: z.string().max(200).optional(),
  country: z.string().max(100).optional(),
  notes: z.string().max(20_000).optional(),
});
export type ClientData = z.infer<typeof ClientDataSchema>;

export const ChecklistItemSchema = z.object({
  id: z.string(),
  label: z.string().max(300),
  done: z.boolean(),
});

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
