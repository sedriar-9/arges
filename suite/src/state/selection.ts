/**
 * The selected client and case, shared by the workspace, popup and side panel
 * through chrome.storage.session (IDs only, never client data). Switching
 * client clears the case; components key their state on the client ID so
 * previews and revealed values are discarded on every switch.
 */
import { useCallback, useEffect, useState } from 'react';
import { browser } from 'wxt/browser';

export const SELECTION_KEY = 'context.selection';

export interface Selection {
  clientId: string | null;
  caseId: string | null;
}

const NONE: Selection = { clientId: null, caseId: null };

export async function readSelection(session = browser.storage.session): Promise<Selection> {
  return ((await session.get(SELECTION_KEY))[SELECTION_KEY] as Selection | undefined) ?? NONE;
}

export async function selectClient(clientId: string | null, caseId: string | null = null, session = browser.storage.session): Promise<Selection> {
  const current = await readSelection(session);
  const next: Selection = {
    clientId,
    caseId: clientId ? (caseId ?? (current.clientId === clientId ? current.caseId : null)) : null,
  };
  await session.set({ [SELECTION_KEY]: next });
  return next;
}

export function useSelection(): [Selection, (clientId: string | null, caseId?: string | null) => Promise<void>] {
  const [sel, setSel] = useState<Selection>(NONE);
  useEffect(() => {
    void readSelection().then(setSel);
    const on = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && changes[SELECTION_KEY]) setSel((changes[SELECTION_KEY].newValue as Selection | undefined) ?? NONE);
    };
    browser.storage.onChanged.addListener(on);
    return () => browser.storage.onChanged.removeListener(on);
  }, []);
  const set = useCallback(async (clientId: string | null, caseId: string | null = null) => {
    setSel(await selectClient(clientId, caseId));
  }, []);
  return [sel, set];
}
