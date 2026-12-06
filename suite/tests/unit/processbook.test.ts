// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { describeChange, describeClick, isSecretField, sensitiveRects } from '../../src/modules/processbook/describe';
import { escapeHtml, readSopFile, toHtml, toMarkdown } from '../../src/modules/processbook/export';
import { scaleRects } from '../../src/components/RedactionEditor';
import type { Sop } from '../../src/modules/processbook/sops';

function page(html: string) {
  document.body.innerHTML = html;
  return (sel: string) => document.querySelector(sel)!;
}

describe('ProcessBook step descriptions', () => {
  it('describes buttons and links by their visible name', () => {
    const $ = page('<button id="b"><span>Continue</span></button><a id="a" href="/next">Next page</a><input id="s" type="submit" value="Send application"><div role="tab" id="t" aria-label="Documents"></div>');
    expect(describeClick($('#b span'))).toEqual({ kind: 'click', title: 'Click the “Continue” button', selectorHint: 'button "Continue"' });
    expect(describeClick($('#a'))!.title).toBe('Click the “Next page” link');
    expect(describeClick($('#s'))!.title).toBe('Click the “Send application” button');
    expect(describeClick($('#t'))!.title).toBe('Click the “Documents” tab');
    expect(describeClick(document.body)).toBeNull();
  });

  it('says which field was filled, never the value', () => {
    const $ = page('<label for="e">Email address</label><input id="e" value="amira@example.com"><label>Country <select id="c"><option>Testland</option></select></label><textarea id="n" placeholder="Notes">secret note</textarea>');
    const e = describeChange($('#e'))!;
    expect(e).toEqual({ kind: 'input', title: 'Fill in “Email address”', selectorHint: 'input "Email address"' });
    expect(JSON.stringify(e)).not.toContain('amira');
    expect(describeChange($('#c'))!.title).toBe('Choose an option in “Country”');
    expect(JSON.stringify(describeChange($('#c')))).not.toContain('Testland');
    expect(JSON.stringify(describeChange($('#n')))).not.toContain('secret note');
  });

  it('records nothing at all for password, one-time-code, card and hidden fields', () => {
    const $ = page(`
      <input id="pw" type="password"><input id="otp" autocomplete="one-time-code"><input id="card" name="cardNumber">
      <input id="h" type="hidden"><input id="cvv" placeholder="CVV"><input id="pin" name="pin">
      <label><input id="show" type="checkbox"> Show password</label>`);
    for (const id of ['pw', 'otp', 'card', 'h', 'cvv', 'pin']) {
      expect(isSecretField($(`#${id}`))).toBe(true);
      expect(describeChange($(`#${id}`))).toBeNull();
      expect(describeClick($(`#${id}`))).toBeNull();
    }
    expect(describeClick($('#show'))!.title).toBe('Tick “Show password”');
  });

  it('scales field rectangles from the page to the screenshot', () => {
    expect(scaleRects([{ x: 10, y: 20, w: 100, h: 30 }], 1000, 500, 2000, 1000)).toEqual([{ x: 20, y: 40, w: 200, h: 60 }]);
    expect(scaleRects([{ x: 990, y: 0, w: 100, h: 10 }], 1000, 500, 1000, 500)).toEqual([{ x: 990, y: 0, w: 10, h: 10 }]);
    expect(sensitiveRects(document)).toEqual([]); // jsdom has no layout: nothing is visible
  });
});

const SOP: Sop = {
  id: 's1',
  version: 2,
  updatedAt: '2026-12-06T00:00:00Z',
  title: 'Submit <script>alert(1)</script>',
  tags: ['uni'],
  ownerLabel: 'Admissions',
  description: 'How to "submit"',
  steps: [{ id: 'a', kind: 'click', title: '<img src=x onerror=alert(1)>', instruction: 'Click it & wait', url: 'https://apply.example.edu/x', selectorHint: 'button', timestamp: '', notes: '' }],
};

describe('ProcessBook exports', () => {
  it('escapes every value in HTML and ships no script', () => {
    const html = toHtml(SOP, new Map());
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain("default-src 'none'");
    expect(escapeHtml(`"'<>&`)).toBe('&quot;&#39;&lt;&gt;&amp;');
  });

  it('escapes Markdown control characters', () => {
    const md = toMarkdown(SOP, new Map());
    expect(md).toContain('# Submit \\<script\\>alert(1)\\</script\\>');
    expect(md).toContain('Page: <https://apply.example.edu/x>');
  });

  it('rejects files that are not guide exports', async () => {
    await expect(readSopFile(new TextEncoder().encode('{"hello":1}'))).rejects.toThrow(/not valid/);
    await expect(readSopFile(new TextEncoder().encode('nonsense'))).rejects.toThrow(/not an ARGES guide/);
  });

  it('import drops non-web links and strips tokens', async () => {
    const file = { format: 'arges-sop', formatVersion: 1, title: 'T', version: 1, steps: [{ kind: 'navigate', title: 'a', url: 'javascript:alert(1)' }, { kind: 'weird', title: 'b', url: 'https://x.example/?token=abc&p=1' }] };
    const imp = await readSopFile(new TextEncoder().encode(JSON.stringify(file)));
    expect(imp.body.steps.map((s) => [s.kind, s.url])).toEqual([
      ['navigate', ''],
      ['manual', 'https://x.example/?p=1'],
    ]);
    expect(imp.warnings).toEqual(['Step 1: the page address was not a web address and was dropped.']);
  });
});
