// A stand-in for the Relay server (server/ at the repo root) that follows the
// same API contract: password login returning a v1 token, Bearer auth,
// cursor-paginated /api/sync, /api/mail for one message's text and the
// handled tick. Synthetic data only. Used by tests/integration/relay.test.ts
// (through fetch()) and tests/e2e/flow6.mjs (as a local HTTP server).

export function createFakeRelay({ password = 'relay-pass' } = {}) {
  let tokens = new Set();
  let seq = 0;
  const accounts = [
    { email: 'student.a@example.com', name: 'Student A', enabled: true },
    { email: 'student.b@example.com', name: 'Student B', enabled: true },
  ];
  const mail = [];
  const requests = [];

  function add(m) {
    seq += 1;
    const row = {
      id: `${m.account}:${m.msg_id}`,
      thread_id: '',
      from_name: '',
      spam: false,
      priority: 'normal',
      read: false,
      handled: false,
      body: '',
      ...m,
      seq,
    };
    const i = mail.findIndex((x) => x.id === row.id);
    if (i >= 0) mail[i] = row;
    else mail.push(row);
    return row;
  }

  // Two mailboxes, three messages each. Message ids are Gmail-style hex.
  const base = Date.parse('2026-12-01T09:00:00Z');
  add({ account: 'student.a@example.com', msg_id: '18c0a1', ts: base, from_email: 'admissions@uni-a.example.edu', subject: 'Offer letter ST-0001', snippet: 'Congratulations', body: 'Dear student, your offer for ST-0001 is attached.' });
  add({ account: 'student.a@example.com', msg_id: '18c0a2', ts: base + 1000, from_email: 'news@uni-a.example.edu', subject: 'Newsletter', snippet: 'Campus news', body: 'News.' });
  add({ account: 'student.a@example.com', msg_id: '18c0a3', ts: base + 2000, from_email: 'visa@embassy.example.gov', subject: 'Visa appointment', snippet: 'Your appointment', body: 'Appointment on 10 Dec.', read: true });
  add({ account: 'student.b@example.com', msg_id: '18c0b1', ts: base + 3000, from_email: 'admissions@uni-b.example.edu', subject: 'Missing transcript', snippet: 'Please send', body: 'Please send your transcript.' });
  add({ account: 'student.b@example.com', msg_id: '18c0b2', ts: base + 4000, from_email: 'shared@agency.example', subject: 'Reference ST-0001 and ST-0002', snippet: 'Both', body: 'Two clients.' });
  add({ account: 'student.b@example.com', msg_id: '18c0b3', ts: base + 5000, from_email: 'fees@uni-b.example.edu', subject: 'Fee reminder', snippet: 'Pay', body: 'Fee due.', handled: true });

  const json = (status, obj) => ({ status, json: obj });

  function handle(method, rawUrl, headers = {}, body = '') {
    const url = new URL(rawUrl, 'http://relay.local');
    const auth = String(headers.authorization || headers.Authorization || '');
    requests.push({ method, path: url.pathname, authed: auth.startsWith('Bearer ') });
    const authed = auth.startsWith('Bearer ') && tokens.has(auth.slice(7));

    if (url.pathname === '/api/login' && method === 'POST') {
      let b = {};
      try {
        b = JSON.parse(body || '{}');
      } catch {}
      if (b.password !== password) return json(401, { ok: false, error: 'That password isn’t right.' });
      const token = `v1.${Date.now()}.${Math.random().toString(36).slice(2)}`;
      tokens.add(token);
      return json(200, { ok: true, token });
    }
    if (url.pathname === '/api/sync' && method === 'GET') {
      if (!authed) return json(401, { ok: false, error: 'Please sign in again.' });
      const cursor = Number(url.searchParams.get('cursor') || 0);
      const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get('limit') || 400)));
      const enabled = new Set(accounts.filter((a) => a.enabled).map((a) => a.email));
      const rows = mail.filter((m) => m.seq > cursor && enabled.has(m.account)).sort((a, b) => a.seq - b.seq).slice(0, limit);
      return json(200, {
        ok: true,
        items: rows.map(({ body: _b, ...r }) => ({ ...r, has_body: true })),
        cursor: rows.length ? rows[rows.length - 1].seq : cursor,
        more: rows.length === limit,
        accounts: accounts.map((a) => ({ email: a.email, name: a.name, auto_name: '', enabled: a.enabled })),
        settings: { keepDays: 10 },
        now: Date.now(),
      });
    }
    if (url.pathname === '/api/mail') {
      if (!authed) return json(401, { ok: false, error: 'Please sign in again.' });
      if (method === 'GET') {
        const m = mail.find((x) => x.id === url.searchParams.get('id'));
        if (!m) return json(404, { ok: false, error: 'This mail is no longer on the server.' });
        return json(200, { ok: true, body: m.body, to: m.account });
      }
      if (method === 'POST') {
        const b = JSON.parse(body || '{}');
        const m = mail.find((x) => x.id === b.id);
        if (!m) return json(404, { ok: false, error: 'This mail is no longer on the server.' });
        if (typeof b.handled === 'boolean') add({ ...m, handled: b.handled });
        return json(200, { ok: true });
      }
    }
    return json(404, { ok: false, error: 'Not found' });
  }

  return {
    handle,
    add,
    accounts,
    mail,
    requests,
    /** Simulates changing ADMIN_PASSWORD on the server: every token stops working. */
    revokeAll() {
      tokens = new Set();
    },
  };
}

/** A fetch() that talks to the fake server in memory. */
export function fakeFetch(relay, origin = 'https://relay.example.com') {
  return async (input, init = {}) => {
    const u = new URL(String(input));
    if (u.origin !== origin) throw new TypeError('Failed to fetch');
    const r = relay.handle(init.method || 'GET', u.pathname + u.search, init.headers || {}, init.body || '');
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  };
}
