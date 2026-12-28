import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tsconfigPaths from 'vite-tsconfig-paths';
import path from 'path';

export default defineConfig({
  plugins: [react(), tsconfigPaths({ ignoreConfigErrors: true })],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.API_PROXY_TARGET ?? 'http://localhost:3000',
      },
      // As in infra/docker/nginx/default.conf.template
      '/geo': {
        target: process.env.GEOCODER_URL ?? 'https://nominatim.openstreetmap.org',
        changeOrigin: true,
        rewrite: (url) => url.replace(/^\/geo/, ''),
      },
    },
  },
});
