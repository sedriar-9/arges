import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

// OCR engine files are served from the extension itself (no CDN): the
// tesseract.js worker and WebAssembly core from npm, and the language models
// from assets/ocr-languages (see assets/ocr-languages/README.md).
const OCR_ASSETS: [string, string][] = [
  ['node_modules/tesseract.js/dist/worker.min.js', 'ocr/worker.min.js'],
  ['node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'ocr/tesseract-core-simd-lstm.wasm.js'],
  ['assets/ocr-languages/eng.traineddata', 'ocr/eng.traineddata'],
  ['assets/ocr-languages/mrz.traineddata', 'ocr/mrz.traineddata'],
  ['assets/ocr-languages/MRZ-MODEL-LICENSE.txt', 'ocr/MRZ-MODEL-LICENSE.txt'],
];

// See docs/permissions/README.md for why each permission is requested.
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  hooks: {
    'build:publicAssets': (wxt, files) => {
      for (const [src, dest] of OCR_ASSETS) files.push({ absoluteSrc: `${wxt.config.root}/${src}`, relativeDest: dest });
    },
  },
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: ({ mode }) => ({
    name: 'ARGES Agency Suite',
    short_name: 'ARGES',
    description:
      'Local-first client workspace for education, immigration and recruitment agencies. Nine tools, one encrypted local database.',
    minimum_chrome_version: '116',
    // activeTab + scripting: reach the current tab only after the user clicks
    // the ARGES button or shortcut on it. Permanent access is optional and
    // requested per site (never <all_urls> up front).
    // tabGroups: DeskFlow restores a client's links as one tab group.
    permissions: ['storage', 'sidePanel', 'alarms', 'activeTab', 'scripting', 'tabGroups', ...(mode === 'e2e' ? ['tabs'] : [])],
    // tabs (read other tabs' addresses) is asked for only when the user
    // chooses DeskFlow → Save open tabs. The e2e build has it up front because
    // tests cannot click Chrome's permission prompt.
    optional_permissions: ['tabs', 'notifications'],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    // The e2e test build is allowed on the local fixture server only.
    // <all_urls> only so tests can take a screenshot without clicking the toolbar button (activeTab).
    ...(mode === 'e2e' ? { host_permissions: ['http://127.0.0.1/*', '<all_urls>'] } : {}),
    action: { default_title: 'ARGES Agency Suite' },
    // OCR runs Tesseract as WebAssembly; no other script source is allowed.
    content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
    commands: {
      _execute_action: { suggested_key: { default: 'Alt+Shift+A' }, description: 'Open ARGES on this page' },
    },
  }),
});
