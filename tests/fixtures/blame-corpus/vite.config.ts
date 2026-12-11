import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { anwc } from '@anwc/vite-plugin';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [anwc({ sourceRoot: fileURLToPath(new URL('../../..', import.meta.url)) }), react()],
  server: { host: '127.0.0.1', port: 0 }
});