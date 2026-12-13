import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
  // React and Supabase change far less often than the app, so they get their own files and stay
  // in the browser's cache across app updates.
  build: { rollupOptions: { output: { manualChunks(id) {
    if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'react';
    if (/node_modules[\\/]@supabase[\\/]/.test(id)) return 'supabase';
    return undefined;
  } } } },
  // Edge Function tests under supabase/ run with Deno (`npm run test:functions`), not Vitest.
  test: { environment: 'jsdom', globals: true, setupFiles: './src/setupTests.js', include: ['src/**/*.test.{js,jsx}'] },
});
