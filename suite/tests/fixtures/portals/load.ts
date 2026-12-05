const PAGES = import.meta.glob('./*.html', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** Loads a fixture portal into the jsdom document and runs its inline scripts. */
export function loadPortal(name: string): void {
  const html = PAGES[`./${name}`];
  if (html === undefined) throw new Error(`No fixture ${name}`);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  document.title = doc.title;
  document.body.innerHTML = doc.body.innerHTML;
  // jsdom in Vitest does not run <script>; run the fixture's inline code ourselves.
  for (const old of Array.from(document.body.querySelectorAll('script'))) {
    const code = old.textContent ?? '';
    old.remove();
    new Function(code)();
  }
}

export const submitted = () => (window as unknown as { __submitted: boolean }).__submitted;
