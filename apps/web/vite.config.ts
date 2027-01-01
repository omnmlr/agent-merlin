import { defineConfig } from 'vite';

// A local developer can explicitly point the HTTP/WS proxy at Core.
// The default preserves origin isolation in the browser.
const target = process.env.MERLIN_DEV_API_TARGET || 'http://127.0.0.1:8787';
const proxy = { '/api': { target, ws: true, changeOrigin: false }, '/preview': { target, changeOrigin: false } };
export default defineConfig(({mode})=>({
  // Dedicated separate stage output. Do not coerce a public fixture build
  // into an authenticated one, or inline executable worklet data URLs.
  ...((mode==='staging'||mode==='owner-review')?{
    base:'/',build:{outDir:mode==='owner-review'?'dist-owner-review':'dist-staging',emptyOutDir:true,assetsInlineLimit:0,sourcemap:false},
    plugins:[{name:'merlin-staging-only',apply:'build' as const,
      configResolved(config){if(config.env.VITE_MERLIN_PUBLIC_FIXTURE==='1')throw Error('Do not mix public fixture and WorkOS staging builds');},
      transformIndexHtml(){return [{tag:'meta',attrs:{name:'merlin-build',content:mode==='owner-review'?'owner-review':'workos-staging'},injectTo:'head' as const}];}}]
  }:mode==='public-live-demo'?{base:'/',build:{outDir:'dist-public-live-demo',emptyOutDir:true,assetsInlineLimit:0,sourcemap:false}}:{}),
  server: {
    proxy,
    host: '127.0.0.1',
  },
  preview: { host: '127.0.0.1', proxy },
}));
