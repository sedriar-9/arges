import { describe, expect, it } from 'vitest';
import { buildValues, longDate, missingFor } from '../../src/modules/replyflow/context';
import { parse, render, TemplateError, unresolved, usedVariables, type Values } from '../../src/modules/replyflow/template';
import { DEFAULT_TEMPLATES, ReplyTemplates } from '../../src/modules/replyflow/templates';
import { DEFAULT_TEMPLATE } from '../../src/modules/docready/checklist';
import type { Case, Client } from '../../src/repositories/repos';

const V: Values = { 'client.givenName': 'Ahmed', 'case.institution': 'University A', 'case.deadline': '31 January 2027' };

describe('ReplyFlow template language', () => {
  it('renders allowlisted variables and conditional blocks', () => {
    const r = render('Dear {{client.givenName}},{{#if case.deadline}} due {{case.deadline}}{{/if}} at {{ case.institution }}.', V);
    expect(r).toEqual({ text: 'Dear Ahmed, due 31 January 2027 at University A.', missing: [] });
    expect(render('A{{#if case.deadline}} due {{case.deadline}}{{/if}}.', {}).text).toBe('A.');
  });

  it('flags a missing deadline and leaves its marker so the draft is blocked', () => {
    const r = render('Please send before {{case.deadline}}.', { ...V, 'case.deadline': '' });
    expect(r.missing).toEqual(['case.deadline']);
    expect(r.text).toBe('Please send before {{case.deadline}}.');
    expect(unresolved(r.text)).toEqual(['{{case.deadline}}']);
    expect(unresolved('Please send before 1 May.')).toEqual([]);
  });

  it.each([
    ['{{client.password}}', /Unknown variable/],
    ['{{constructor}}', /Unknown variable/],
    ['{{client.__proto__}}', /Unknown variable/],
    ['{{alert(1)}}', /Unknown variable/],
    ['{{client.givenName | upper}}', /Unknown variable/],
    ['{{#if case.deadline}}{{#if client.email}}x{{/if}}{{/if}}', /cannot contain/],
    ['{{#if case.deadline}} open', /never closed/],
    ['{{/if}}', /without a matching/],
    ['{{#if nope}}x{{/if}}', /Unknown variable/],
    ['Hello {{client.givenName}', /not part of a complete tag/],
    ['{{}}', /Empty/],
  ])('rejects %s', (src, msg) => {
    expect(() => parse(src)).toThrow(TemplateError);
    expect(() => parse(src)).toThrow(msg);
  });

  it('inserts values as plain text, never parsed again (no injection)', () => {
    const evil: Values = { 'client.givenName': '{{case.reference}} <img src=x onerror=alert(1)>', 'case.reference': 'SECRET-REF' };
    const r = render('Hi {{client.givenName}}', evil);
    expect(r.text).toBe('Hi {{case.reference}} <img src=x onerror=alert(1)>');
    expect(r.text).not.toContain('SECRET-REF');
    // The leftover braces from the value still block copy/insert until a person edits them.
    expect(unresolved(r.text)).toEqual(['{{case.reference}}']);
  });

  it('strips control and bidirectional-override characters from values', () => {
    expect(render('{{client.givenName}}', { 'client.givenName': 'A\u0000b‮c\r\nd' }).text).toBe('Abc\nd');
  });

  it('keeps single braces as text (no triple-brace raw output)', () => {
    expect(render('{{{client.givenName}}}', V).text).toBe('{Ahmed}');
  });

  it('lists the variables a template uses', () => {
    expect(usedVariables('{{client.givenName}} {{#if case.deadline}}{{case.deadline}}{{/if}} {{client.givenName}}')).toEqual(['client.givenName', 'case.deadline']);
  });

  it('every built-in template parses', () => {
    for (const t of DEFAULT_TEMPLATES) expect(() => ReplyTemplates.check(t)).not.toThrow();
  });
});

describe('ReplyFlow values', () => {
  const client = { id: 'c1', externalId: 'ST-0021', status: 'active', createdAt: '', updatedAt: '', data: { displayName: 'Ahmed Rahman', givenName: 'Ahmed', familyName: 'Rahman', passportExpiry: '2030-02-01' } } as Client;
  const kase = { id: 'k1', clientId: 'c1', status: 'awaiting', deadline: '2027-01-31', portalOrigin: '', createdAt: '', updatedAt: '', data: { institution: 'University A', reference: 'APP-9', checklist: [{ id: '1', label: 'Bank statement', done: false }, { id: '2', label: 'Passport', done: true }] } } as Case;

  it('formats dates unambiguously and builds the allowlisted values', () => {
    expect(longDate('2027-01-31')).toBe('31 January 2027');
    expect(longDate('')).toBe('');
    const v = buildValues({ client, kase, missingDocuments: ['Bank statement'], settings: { agencyName: 'Agency', agentName: 'Sara' }, today: new Date(2026, 11, 6) });
    expect(v).toMatchObject({
      'client.fullName': 'Ahmed Rahman',
      'client.id': 'ST-0021',
      'case.deadline': '31 January 2027',
      'case.status': 'awaiting a decision',
      'case.missingDocuments': '- Bank statement',
      'client.passportExpiry': '1 February 2030',
      today: '6 December 2026',
    });
    expect(buildValues({ client, kase: null, missingDocuments: [], settings: { agencyName: '', agentName: '' } })['case.deadline']).toBe('');
  });

  it('missing documents come from the case checklist, else from the DocReady checklist', () => {
    expect(missingFor(kase, [], DEFAULT_TEMPLATE)).toEqual(['Bank statement']);
    const noList = { ...kase, data: { ...kase.data, checklist: [] } } as Case;
    const missing = missingFor(noList, [{ id: 'd', category: 'passport', kind: 'pdf', size: 1000, pages: 1 }], DEFAULT_TEMPLATE);
    expect(missing).not.toContain('Passport');
    expect(missing.length).toBe(DEFAULT_TEMPLATE.required.length - 1);
  });
});
