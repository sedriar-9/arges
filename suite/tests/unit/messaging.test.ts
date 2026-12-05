import { describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { handleMessage } from '../../src/messaging/handler';
import { PASS, TEST_ITERATIONS, freshEnv } from '../helpers';

const ID = 'ext-id';
const ORIGIN = 'chrome-extension://ext-id/';
const page = { id: ID, url: `${ORIGIN}app.html` };
const deps = (vault: ReturnType<typeof freshEnv>['vault']) => ({ vault, extensionId: ID, extensionOrigin: ORIGIN, session: fakeBrowser.storage.session });
const CLIENT = '6f1c2b8e-3b1a-4c55-9d0e-2a1f6f8a9b10';

describe('typed messaging', () => {
  it('rejects other extensions, web pages and content scripts', async () => {
    const { vault } = freshEnv();
    for (const sender of [{ id: 'other', url: `${ORIGIN}x` }, { id: ID, url: 'https://evil.example/' }, { id: ID }]) {
      const r = await handleMessage({ type: 'GET_CONTEXT', nonce: 'abcdefgh' }, sender, deps(vault));
      expect(r).toMatchObject({ ok: false, error: { code: 'FORBIDDEN_SENDER' } });
    }
  });

  it('rejects malformed and unknown commands', async () => {
    const { vault } = freshEnv();
    expect(await handleMessage({ type: 'DROP_TABLES', nonce: 'abcdefgh' }, page, deps(vault))).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    expect(await handleMessage({ type: 'GET_CONTEXT' }, page, deps(vault))).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    expect(await handleMessage({ type: 'SELECT_CLIENT', nonce: 'abcdefgh', clientId: 'not-a-uuid' }, page, deps(vault))).toMatchObject({ ok: false });
  });

  it('reports context and refuses client selection while locked', async () => {
    const { vault } = freshEnv();
    expect(await handleMessage({ type: 'GET_CONTEXT', nonce: 'abcdefgh' }, page, deps(vault))).toEqual({
      ok: true,
      data: { vault: 'uninitialized', selectedClientId: null, selectedCaseId: null },
    });
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    await vault.lock();
    expect(await handleMessage({ type: 'SELECT_CLIENT', nonce: 'abcdefgh', clientId: CLIENT }, page, deps(vault))).toMatchObject({
      ok: false,
      error: { code: 'LOCKED', retryable: true },
    });
  });

  it('selects a client and clears the case when the client is cleared', async () => {
    const { vault } = freshEnv();
    await vault.create(PASS, { iterations: TEST_ITERATIONS });
    await handleMessage({ type: 'SELECT_CLIENT', nonce: 'abcdefgh', clientId: CLIENT, caseId: CLIENT }, page, deps(vault));
    expect(await handleMessage({ type: 'GET_CONTEXT', nonce: 'abcdefgh' }, page, deps(vault))).toMatchObject({ data: { selectedClientId: CLIENT, selectedCaseId: CLIENT } });
    await handleMessage({ type: 'SELECT_CLIENT', nonce: 'abcdefgh', clientId: null, caseId: CLIENT }, page, deps(vault));
    expect(await handleMessage({ type: 'GET_CONTEXT', nonce: 'abcdefgh' }, page, deps(vault))).toMatchObject({ data: { selectedClientId: null, selectedCaseId: null } });
  });

  it('reserved commands answer NOT_AVAILABLE', async () => {
    const { vault } = freshEnv();
    expect(await handleMessage({ type: 'APPLY_FILL', nonce: 'abcdefgh' }, page, deps(vault))).toMatchObject({ ok: false, error: { code: 'NOT_AVAILABLE' } });
  });
});
