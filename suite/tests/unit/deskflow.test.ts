import { describe, expect, it } from 'vitest';
import { cleanLink, displayTitle, guessCategory, InvalidLink, type SavedLink } from '../../src/modules/deskflow/links';
import { forgetTab, groupTitle, openLinkIds, restoreWorkspace, type LiveMap, type TabInfo, type TabsApi } from '../../src/modules/deskflow/tabs';

describe('DeskFlow link cleaning', () => {
  it('removes credential-like query parameters, user:password and token fragments by default', () => {
    const r = cleanLink('https://user:secret@apply.example.edu/app/42?step=3&token=abc123&SessionId=xyz&lang=en&X-Amz-Signature=deadbeef#access_token=zzz&x=1');
    expect(r.url).toBe('https://apply.example.edu/app/42?step=3&lang=en');
    expect(r.removed).toEqual(expect.arrayContaining(['sign-in name or password in the address', '“token” parameter', '“SessionId” parameter', '“X-Amz-Signature” parameter', 'token after #']));
  });

  it('keeps ordinary addresses unchanged', () => {
    const plain = 'https://apply.example.edu/applications/123?tab=documents#section-2';
    expect(cleanLink(plain)).toEqual({ url: plain, removed: [], suspiciousPath: false });
  });

  it.each(['oauth_token', 'auth_code', 'reset-key', 'jsessionid', 'sig', 'otp', 'id_token', 'state', 'password'])('treats “%s” as sensitive', (name) => {
    expect(cleanLink(`https://x.example/?${name}=1&keep=2`).url).toBe('https://x.example/?keep=2');
  });

  it('flags a path that looks like a magic-link token without changing it', () => {
    const r = cleanLink('https://portal.example/verify/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl');
    expect(r.suspiciousPath).toBe(true);
    expect(r.url).toContain('/verify/eyJ');
  });

  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<b>x</b>', 'chrome://settings', 'ftp://x.example/', 'not a url', ''])('rejects %s', (u) => {
    expect(() => cleanLink(u)).toThrow(InvalidLink);
  });

  it('suggests categories and falls back to host and path for titles', () => {
    expect(guessCategory('https://mail.google.com/mail/u/0/')).toBe('mail');
    expect(guessCategory('https://apply.example.edu/x')).toBe('portal');
    expect(guessCategory('https://www.example.edu/courses')).toBe('institution');
    expect(guessCategory('https://reference.example.com/', ['https://reference.example.com'])).toBe('portal');
    expect(displayTitle('  ', 'https://a.example/b/c')).toBe('a.example/b/c');
  });
});

/** In-memory browser: tabs with groups, plus a session store. It has no way to close or move tabs, and nor does DeskFlow. */
function fakeBrowser(initial: { url: string; groupId?: number }[] = []) {
  let nextTab = 100;
  let nextGroup = 1;
  const tabs = new Map<number, TabInfo & { url: string }>();
  const groups = new Map<number, { windowId: number; title?: string }>();
  for (const t of initial) {
    const id = nextTab++;
    tabs.set(id, { id, windowId: 1, groupId: t.groupId ?? -1, url: t.url });
  }
  let live: LiveMap = {};
  let focused: number | null = null;
  const api: TabsApi = {
    async getTab(id) {
      const t = tabs.get(id);
      return t ? { id: t.id, windowId: t.windowId, groupId: t.groupId } : null;
    },
    async createTab({ url, windowId }) {
      const id = nextTab++;
      tabs.set(id, { id, windowId, groupId: -1, url });
      return { id, windowId, groupId: -1 };
    },
    async group(ids, { groupId, windowId }) {
      const g = groupId ?? nextGroup++;
      if (!groups.has(g)) groups.set(g, { windowId });
      for (const id of ids) tabs.get(id)!.groupId = g;
      return g;
    },
    async updateGroup(id, p) {
      groups.get(id)!.title = p.title;
    },
    async groupExists(id) {
      const has = [...tabs.values()].some((t) => t.groupId === id);
      return has && groups.has(id) ? { windowId: groups.get(id)!.windowId } : null;
    },
    async focus(id) {
      focused = id;
    },
    async currentWindowId() {
      return 1;
    },
    async loadLive() {
      return structuredClone(live);
    },
    async saveLive(m) {
      live = structuredClone(m);
    },
  };
  return {
    api,
    tabs,
    groups,
    close: (id: number) => tabs.delete(id),
    ungroup: (id: number) => (tabs.get(id)!.groupId = -1),
    focused: () => focused,
    live: () => live,
  };
}

const link = (id: string, url: string): SavedLink => ({ id, url, title: id, category: 'portal' });
const WS = { id: 'ws-1', name: 'Uni A', links: [link('a', 'https://a.example/'), link('b', 'https://b.example/'), link('c', 'https://c.example/')] };

describe('DeskFlow restore', () => {
  it('opens the workspace links in one titled group and leaves other tabs alone', async () => {
    const b = fakeBrowser([{ url: 'https://news.example/' }, { url: 'https://other.example/', groupId: 77 }]);
    b.groups.set(77, { windowId: 1, title: 'Someone else' });
    const before = [...b.tabs.values()].map((t) => ({ ...t }));
    const r = await restoreWorkspace(b.api, WS, 'ST-0021', undefined);
    expect(r).toMatchObject({ opened: 3, alreadyOpen: 0 });
    const inGroup = [...b.tabs.values()].filter((t) => t.groupId === r.groupId);
    expect(inGroup.map((t) => t.url)).toEqual(['https://a.example/', 'https://b.example/', 'https://c.example/']);
    expect(b.groups.get(r.groupId)!.title).toBe(groupTitle('ST-0021', 'Uni A'));
    expect(b.groups.get(77)!.title).toBe('Someone else');
    for (const t of before) expect(b.tabs.get(t.id)).toEqual(t);
    expect(b.focused()).toBe(inGroup[0]!.id);
  });

  it('opens only the selected links', async () => {
    const b = fakeBrowser();
    const r = await restoreWorkspace(b.api, WS, 'ST-1', ['b']);
    expect(r.opened).toBe(1);
    expect([...b.tabs.values()].map((t) => t.url)).toEqual(['https://b.example/']);
    await expect(restoreWorkspace(b.api, WS, 'ST-1', [])).rejects.toThrow(/at least one/);
  });

  it('restoring again reuses open tabs, and a closed tab is simply reopened', async () => {
    const b = fakeBrowser();
    const first = await restoreWorkspace(b.api, WS, 'ST-1');
    const again = await restoreWorkspace(b.api, WS, 'ST-1');
    expect(again).toEqual({ opened: 0, alreadyOpen: 3, groupId: first.groupId });
    expect(b.tabs.size).toBe(3);

    const tabB = b.live()['ws-1']!.tabs['b']!;
    b.close(tabB);
    expect(await openLinkIds(b.api, 'ws-1')).toEqual(new Set(['a', 'c']));
    const third = await restoreWorkspace(b.api, WS, 'ST-1');
    expect(third).toEqual({ opened: 1, alreadyOpen: 2, groupId: first.groupId });
    expect([...b.tabs.values()].filter((t) => t.groupId === first.groupId).map((t) => t.url).sort()).toEqual(['https://a.example/', 'https://b.example/', 'https://c.example/']);
  });

  it('a tab the user dragged out of the group is left where it is and a new one opens', async () => {
    const b = fakeBrowser();
    const first = await restoreWorkspace(b.api, WS, 'ST-1');
    const tabA = b.live()['ws-1']!.tabs['a']!;
    b.ungroup(tabA);
    const r = await restoreWorkspace(b.api, WS, 'ST-1');
    expect(r.opened).toBe(1);
    expect(b.tabs.get(tabA)!.groupId).toBe(-1);
    expect(b.tabs.size).toBe(4);
    expect(r.groupId).toBe(first.groupId);
  });

  it('starts a fresh group when every tab of the old one was closed (e.g. after a restart)', async () => {
    const b = fakeBrowser();
    const first = await restoreWorkspace(b.api, WS, 'ST-1');
    for (const id of Object.values(b.live()['ws-1']!.tabs)) b.close(id);
    const r = await restoreWorkspace(b.api, WS, 'ST-1');
    expect(r.opened).toBe(3);
    expect(r.groupId).not.toBe(first.groupId);
  });

  it('two workspaces get separate groups', async () => {
    const b = fakeBrowser();
    const one = await restoreWorkspace(b.api, WS, 'ST-1');
    const two = await restoreWorkspace(b.api, { ...WS, id: 'ws-2', name: 'Uni B' }, 'ST-2');
    expect(one.groupId).not.toBe(two.groupId);
    expect(b.groups.get(two.groupId)!.title).toBe('ST-2 · Uni B');
  });

  it('a link removed from the workspace is no longer tracked', async () => {
    const b = fakeBrowser();
    await restoreWorkspace(b.api, WS, 'ST-1');
    await restoreWorkspace(b.api, { ...WS, links: WS.links.filter((l) => l.id !== 'c') }, 'ST-1');
    expect(Object.keys(b.live()['ws-1']!.tabs).sort()).toEqual(['a', 'b']);
  });

  it('forgetTab drops a closed tab and empty workspaces', () => {
    const m: LiveMap = { w1: { groupId: 1, windowId: 1, tabs: { a: 5, b: 6 } }, w2: { groupId: 2, windowId: 1, tabs: { a: 7 } } };
    expect(forgetTab(m, 5)).toEqual({ w1: { groupId: 1, windowId: 1, tabs: { b: 6 } }, w2: m.w2 });
    expect(forgetTab(m, 7)).toEqual({ w1: m.w1 });
  });
});
