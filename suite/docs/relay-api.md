# Relay API contract (as used by the suite)

The optional Relay connector talks to the Relay server in `server/` at the root
of this repository. That server is unchanged by the suite; this page records
the part of its API the suite depends on, so either side can change safely.
`tests/fixtures/fake-relay.mjs` implements the same contract for tests.

Every response is JSON with `ok: true` plus fields, or `ok: false` plus
`error` (a message for people). `401` means "sign in again".

| Call | Request | Response | Used for |
|---|---|---|---|
| `POST /api/login` | `{ "password": "…" }` | `{ "token": "v1.<issued ms>.<signature>" }` | Connect and sign in again. The password is the server's `ADMIN_PASSWORD`. |
| `GET /api/sync?cursor=<n>&limit=<n>` | `Authorization: Bearer <token>` | `{ items, cursor, more, accounts }` | Pulling message details changed since `cursor`. Repeat while `more` is true (the suite stops after 25 pages of 400 and continues on the next refresh). |
| `GET /api/mail?id=<item id>` | Bearer | `{ body, to }` | **Show full text**, only when the user asks. |
| `POST /api/mail` | Bearer, `{ "id": "<item id>", "handled": true }` | `{}` | **Mark handled**, only when the user clicks it. |

`items[]` fields read by the suite: `id` (Relay's item id), `account`
(mailbox address), `msg_id` (Gmail message id), `thread_id`, `ts` (ms),
`from_name`, `from_email`, `subject`, `snippet`, `spam`, `priority`, `read`,
`handled`. Everything is validated; unknown or malformed rows are skipped.
`accounts[]`: `email`, `name`, `auto_name`, `enabled`.

## Behaviour

* **Authorization**: explicit. The user types the server address and the
  password; the suite asks Chrome for access to that one origin first. The
  token is sealed in the vault; the password is never stored.
* **Scope**: the token is Relay's admin sign-in (Relay has no narrower role).
  The suite only reads message details, reads one message's text on request,
  and sets "handled" on request. It never deletes, imports students or changes
  Relay settings.
* **Revocation**: Relay tokens are signed and valid for a year; they cannot be
  cancelled one by one. Changing `ADMIN_PASSWORD` (or `SESSION_SECRET`) on the
  server invalidates every token at once; the suite then shows "Sign in again"
  and hides counts.
* **Disconnect**: the suite forgets the token and cursor, gives back the
  Chrome host permission, and removes downloaded Relay emails that were not
  linked to a client. Linked emails stay with their clients. Nothing is
  deleted on the server.
* **Identity**: each message is stored once per mailbox and Gmail message id,
  so mail saved from Gmail and the same mail arriving through Relay are one
  item. "Open in Gmail" uses `authuser=<mailbox address>` so it opens that
  mailbox, never another signed-in account.
* **Cost**: Relay's hosting (Vercel, Postgres) is separate from the suite and
  not part of the zero-cost local edition.
