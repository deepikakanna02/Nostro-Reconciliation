import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the API runs separately: npm run dev:api in the folder above.
const api = ['/auth', '/accounts', '/files', '/breaks', '/fixes', '/stats', '/alerts', '/ops'];

export default defineConfig({
  base: './',
  build: { assetsInlineLimit: 0 }, // the site's content policy doesn't allow fonts inside the stylesheet
  plugins: [react()],
  server: { proxy: Object.fromEntries(api.map((p) => [p, process.env.API_URL ?? 'http://localhost:4000'])) },
});
