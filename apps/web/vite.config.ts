import { defineConfig } from 'vite';

// A local developer can explicitly point the HTTP/WS proxy at Core.
// The default preserves origin isolation in the browser.
const target = process.env.MERLIN_DEV_API_TARGET || 'http://127.0.0.1:8787';
const proxy = { '/api': { target, ws: true, changeOrigin: false }, '/preview': { target, changeOrigin: false } };
export default defineConfig({
  server: {
    proxy,
    host: '127.0.0.1',
  },
  preview: { host: '127.0.0.1', proxy },
});
