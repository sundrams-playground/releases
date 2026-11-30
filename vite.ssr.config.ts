import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { normalizeBase } from './shared/site-paths.mjs';

// This bundle only runs while building the static HTML, never on the host.
export default defineConfig(({mode}) => ({
  base: normalizeBase(loadEnv(mode, '.', 'SITE_').SITE_BASE_PATH),
  plugins: [react()],
  build: {
    ssr: 'src/prerender.tsx',
    outDir: 'work/ssr',
    emptyOutDir: true,
    copyPublicDir: false,
    rollupOptions: {
      output: {
        format: 'es',
        entryFileNames: 'render.mjs',
        chunkFileNames: '[name]-[hash].mjs',
      },
    },
  },
}));
