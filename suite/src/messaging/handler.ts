import { browser } from 'wxt/browser';
import { getVault, type Vault } from '../security/vault';
import { readSelection, selectClient } from '../state/selection';
import { RequestSchema, fail, isTrustedSender, ok, type Context, type Response } from './protocol';


export async function handleMessage(
  raw: unknown,
  sender: { id?: string; url?: string },
  deps: { vault?: Vault; extensionId?: string; extensionOrigin?: string; session?: typeof browser.storage.session } = {},
): Promise<Response> {
  const extensionId = deps.extensionId ?? browser.runtime.id;
  const extensionOrigin = deps.extensionOrigin ?? browser.runtime.getURL('/');
  const session = deps.session ?? browser.storage.session;
  if (!isTrustedSender(sender, extensionId, extensionOrigin)) return fail('FORBIDDEN_SENDER', 'Sender not allowed.');
  const parsed = RequestSchema.safeParse(raw);
  if (!parsed.success) return fail('INVALID_REQUEST', 'Malformed request.');
  const req = parsed.data;
  const vault = deps.vault ?? getVault();
  try {
    switch (req.type) {
      case 'GET_CONTEXT': {
        const sel = await readSelection(session);
        const ctx: Context = { vault: await vault.status(), selectedClientId: sel.clientId, selectedCaseId: sel.caseId };
        return ok(ctx);
      }
      case 'SELECT_CLIENT': {
        if ((await vault.status()) !== 'unlocked') return fail('LOCKED', 'Unlock the vault first.', true);
        const r = req as { clientId: string | null; caseId: string | null };
        // Switching clients clears any case selection that belonged to the previous one.
        return ok(await selectClient(r.clientId, r.caseId, session));
      }
      default:
        return fail('NOT_AVAILABLE', `${req.type} is not available in this version.`);
    }
  } catch {
    return fail('INTERNAL', 'Something went wrong.', true);
  }
}
