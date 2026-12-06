/**
 * DeskFlow and the browser (spec §4.7). Restore recreates a workspace's tabs
 * in one Chrome tab group; it never closes, moves or reloads any other tab.
 *
 * Live tab ids are tracked apart from the durable links, in
 * chrome.storage.session, so they vanish when the browser restarts. Every
 * restore reconciles first: a tracked tab that was closed, or that the user
 * dragged out of the group, is forgotten and reopened if needed, so a deleted
 * tab never breaks a saved link.
 */
import { browser } from 'wxt/browser';
import type { SavedLink } from './links';

export interface LiveWorkspace {
  groupId: number;
  windowId: number;
  /** linkId -> tabId */
  tabs: Record<string, number>;
}
export type LiveMap = Record<string, LiveWorkspace>;

export interface TabInfo {
  id: number;
  windowId: number;
  groupId: number;
}

/** The parts of the tabs, tabGroups and windows APIs DeskFlow uses, so tests can supply a fake. */
export interface TabsApi {
  getTab(id: number): Promise<TabInfo | null>;
  createTab(p: { url: string; windowId: number; active: boolean }): Promise<TabInfo>;
  group(tabIds: number[], target: { groupId?: number; windowId: number }): Promise<number>;
  updateGroup(groupId: number, p: { title: string; color: 'blue'; collapsed: boolean }): Promise<void>;
  groupExists(groupId: number): Promise<{ windowId: number } | null>;
  focus(tabId: number, windowId: number): Promise<void>;
  currentWindowId(): Promise<number>;
  loadLive(): Promise<LiveMap>;
  saveLive(m: LiveMap): Promise<void>;
}

export const LIVE_KEY = 'deskflow.live';
const NO_GROUP = -1;

export function chromeTabsApi(): TabsApi {
  return {
    async getTab(id) {
      try {
        const t = await browser.tabs.get(id);
        return t.id === undefined ? null : { id: t.id, windowId: t.windowId!, groupId: t.groupId ?? NO_GROUP };
      } catch {
        return null;
      }
    },
    async createTab({ url, windowId, active }) {
      const t = await browser.tabs.create({ url, windowId, active });
      return { id: t.id!, windowId: t.windowId!, groupId: t.groupId ?? NO_GROUP };
    },
    async group(tabIds, { groupId, windowId }) {
      const ids = tabIds as [number, ...number[]];
      return groupId !== undefined ? browser.tabs.group({ tabIds: ids, groupId }) : browser.tabs.group({ tabIds: ids, createProperties: { windowId } });
    },
    async updateGroup(groupId, p) {
      await browser.tabGroups.update(groupId, p);
    },
    async groupExists(groupId) {
      try {
        const g = await browser.tabGroups.get(groupId);
        return { windowId: g.windowId };
      } catch {
        return null;
      }
    },
    async focus(tabId, windowId) {
      await browser.tabs.update(tabId, { active: true });
      await browser.windows.update(windowId, { focused: true });
    },
    async currentWindowId() {
      return (await browser.windows.getCurrent()).id!;
    },
    async loadLive() {
      const v = (await browser.storage.session.get(LIVE_KEY))[LIVE_KEY];
      return v && typeof v === 'object' ? (v as LiveMap) : {};
    },
    async saveLive(m) {
      await browser.storage.session.set({ [LIVE_KEY]: m });
    },
  };
}

/** Drops tracked tabs that are gone or were moved out of the workspace's group. */
export async function reconcile(api: TabsApi, live: LiveWorkspace | undefined): Promise<LiveWorkspace | undefined> {
  if (!live) return undefined;
  const g = await api.groupExists(live.groupId);
  if (!g) return undefined;
  const tabs: Record<string, number> = {};
  for (const [linkId, tabId] of Object.entries(live.tabs)) {
    const t = await api.getTab(tabId);
    if (t && t.groupId === live.groupId) tabs[linkId] = tabId;
  }
  return { groupId: live.groupId, windowId: g.windowId, tabs };
}

export interface RestoreResult {
  opened: number;
  alreadyOpen: number;
  groupId: number;
}

/** Group label shown in Chrome's tab strip. Kept short; holds the client ID and workspace name only. */
export function groupTitle(externalId: string, name: string): string {
  return `${externalId} · ${name}`.slice(0, 60);
}

/**
 * Opens the chosen links (default: all) in the workspace's tab group,
 * reusing tabs that are still open. Other tabs are never touched.
 */
export async function restoreWorkspace(
  api: TabsApi,
  ws: { id: string; name: string; links: SavedLink[] },
  externalId: string,
  linkIds?: string[],
): Promise<RestoreResult> {
  const chosen = linkIds ? ws.links.filter((l) => linkIds.includes(l.id)) : ws.links;
  if (!chosen.length) throw new Error('Choose at least one link to open.');
  const all = await api.loadLive();
  let live = await reconcile(api, all[ws.id]);
  // Links that were removed from the workspace are no longer tracked.
  if (live) for (const k of Object.keys(live.tabs)) if (!ws.links.some((l) => l.id === k)) delete live.tabs[k];

  const windowId = live?.windowId ?? (await api.currentWindowId());
  const created: { linkId: string; tabId: number }[] = [];
  for (const l of chosen) {
    if (live?.tabs[l.id] !== undefined) continue;
    const t = await api.createTab({ url: l.url, windowId, active: false });
    created.push({ linkId: l.id, tabId: t.id });
  }
  let groupId = live?.groupId;
  if (created.length) {
    groupId = await api.group(
      created.map((c) => c.tabId),
      live ? { groupId: live.groupId, windowId } : { windowId },
    );
  }
  if (groupId === undefined) throw new Error('Could not create the tab group.');
  await api.updateGroup(groupId, { title: groupTitle(externalId, ws.name), color: 'blue', collapsed: false });

  const tabs = { ...(live?.tabs ?? {}) };
  for (const c of created) tabs[c.linkId] = c.tabId;
  live = { groupId, windowId, tabs };
  all[ws.id] = live;
  await api.saveLive(all);

  const first = tabs[chosen[0]!.id];
  if (first !== undefined) await api.focus(first, windowId);
  return { opened: created.length, alreadyOpen: chosen.length - created.length, groupId };
}

/** Which of a workspace's links currently have a live tab (after reconciling). */
export async function openLinkIds(api: TabsApi, workspaceId: string): Promise<Set<string>> {
  const all = await api.loadLive();
  const live = await reconcile(api, all[workspaceId]);
  if (live) all[workspaceId] = live;
  else delete all[workspaceId];
  await api.saveLive(all);
  return new Set(Object.keys(live?.tabs ?? {}));
}

/** Called by the background when a tab closes. */
export function forgetTab(m: LiveMap, tabId: number): LiveMap {
  const out: LiveMap = {};
  for (const [ws, live] of Object.entries(m)) {
    const tabs = Object.fromEntries(Object.entries(live.tabs).filter(([, t]) => t !== tabId));
    if (Object.keys(tabs).length) out[ws] = { ...live, tabs };
  }
  return out;
}

// ---------- choosing tabs to save ----------

export interface OpenTab {
  tabId: number;
  windowId: number;
  url: string;
  title: string;
  active: boolean;
}

/** Reading other tabs' addresses needs Chrome's optional "tabs" permission, asked for only here. Call from a click. */
export async function requestTabsAccess(): Promise<boolean> {
  if (await browser.permissions.contains({ permissions: ['tabs'] })) return true;
  return browser.permissions.request({ permissions: ['tabs'] });
}

export async function hasTabsAccess(): Promise<boolean> {
  return browser.permissions.contains({ permissions: ['tabs'] });
}

/** Normal-window web tabs (http/https), current window first. */
export async function listOpenTabs(): Promise<OpenTab[]> {
  const current = (await browser.windows.getCurrent()).id;
  const tabs = await browser.tabs.query({ windowType: 'normal' });
  return tabs
    .filter((t) => t.id !== undefined && typeof t.url === 'string' && /^https?:\/\//.test(t.url))
    .map((t) => ({ tabId: t.id!, windowId: t.windowId!, url: t.url!, title: t.title ?? '', active: !!t.active }))
    .sort((a, b) => Number(b.windowId === current) - Number(a.windowId === current) || a.tabId - b.tabId);
}
