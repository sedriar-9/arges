import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

// See docs/permissions/README.md for why each permission is requested.
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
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
    permissions: ['storage', 'sidePanel', 'alarms', 'activeTab', 'scripting'],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    // The e2e test build is allowed on the local fixture server only.
    ...(mode === 'e2e' ? { host_permissions: ['http://127.0.0.1/*'] } : {}),
    action: { default_title: 'ARGES Agency Suite' },
    commands: {
      _execute_action: { suggested_key: { default: 'Alt+Shift+A' }, description: 'Open ARGES on this page' },
    },
  }),
});
