import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { normalizeBase } from './shared/site-paths.mjs';
export default defineConfig(({mode}) => ({ base: normalizeBase(loadEnv(mode, '.', 'SITE_').SITE_BASE_PATH), plugins: [react()], server: { host: '127.0.0.1' } }));
