import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

// See docs/permissions/README.md for why each permission is requested.
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: 'ARGES Agency Suite',
    short_name: 'ARGES',
    description:
      'Local-first client workspace for education, immigration and recruitment agencies. Nine tools, one encrypted local database.',
    minimum_chrome_version: '116',
    // Phase 0 needs only these. Host access, tabs, scripting, notifications and
    // tab groups are added in the phases that use them, as optional permissions.
    permissions: ['storage', 'sidePanel', 'alarms'],
    action: { default_title: 'ARGES Agency Suite' },
  },
});
