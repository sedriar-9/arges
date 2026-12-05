/**
 * Typed messages between extension contexts (§6). Every request is validated
 * with Zod, checked against the command allowlist and the sender, and answered
 * with { ok: true, data } or { ok: false, error: { code, message, retryable } }.
 *
 * Phase 0 implements GET_CONTEXT and SELECT_CLIENT. The rest are reserved so
 * the allowlist is fixed up front; they answer NOT_AVAILABLE until their phase.
 */
import { z } from 'zod';

export const COMMANDS = [
  'GET_CONTEXT',
  'SELECT_CLIENT',
  'SCAN_FORM',
  'PREVIEW_FILL',
  'APPLY_FILL',
  'WATCH_SNAPSHOT',
  'SAVE_SOP_STEP',
  'INSERT_DRAFT',
] as const;
export type Command = (typeof COMMANDS)[number];

export const RequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('GET_CONTEXT'), nonce: z.string().min(8).max(64) }),
  z.object({
    type: z.literal('SELECT_CLIENT'),
    nonce: z.string().min(8).max(64),
    clientId: z.string().uuid().nullable(),
    caseId: z.string().uuid().nullable().default(null),
  }),
  ...(['SCAN_FORM', 'PREVIEW_FILL', 'APPLY_FILL', 'WATCH_SNAPSHOT', 'SAVE_SOP_STEP', 'INSERT_DRAFT'] as const).map((t) =>
    z.object({ type: z.literal(t), nonce: z.string().min(8).max(64) }),
  ),
] as [z.ZodObject, z.ZodObject, ...z.ZodObject[]]);
export type Request = z.infer<typeof RequestSchema>;

export type ErrorCode = 'INVALID_REQUEST' | 'FORBIDDEN_SENDER' | 'LOCKED' | 'NOT_AVAILABLE' | 'INTERNAL';

export type Response<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: { code: ErrorCode; message: string; retryable: boolean } };

export interface Context {
  vault: 'uninitialized' | 'locked' | 'unlocked';
  selectedClientId: string | null;
  selectedCaseId: string | null;
}

export const ok = <T>(data: T): Response<T> => ({ ok: true, data });
export const fail = (code: ErrorCode, message: string, retryable = false): Response<never> => ({
  ok: false,
  error: { code, message, retryable },
});

/** Accepts only messages from this extension's own pages (no content scripts in Phase 0). */
export function isTrustedSender(sender: { id?: string; url?: string; tab?: unknown }, extensionId: string, extensionOrigin: string): boolean {
  if (sender.id !== extensionId) return false;
  return typeof sender.url === 'string' && sender.url.startsWith(extensionOrigin);
}
