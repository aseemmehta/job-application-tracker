import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Content-Security-Policy, added to the built page only (the dev server needs inline scripts).
// Includes 'wasm-unsafe-eval' for sql.js WebAssembly and worker-src blob: for pdfjs-dist worker.
const CSP = [
  "script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com/gsi/client https://www.googletagmanager.com/gtag/js",
  "worker-src 'self' blob:",
  "img-src 'self' data: https://*.google-analytics.com https://*.googletagmanager.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "connect-src 'self' https://www.googleapis.com https://oauth2.googleapis.com https://accounts.google.com/gsi/ https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com",
  "frame-src https://accounts.google.com/gsi/",
].join('; ');

const csp = () => ({
  name: 'inject-csp',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
  ],
});

export default defineConfig({
  // Relative asset paths: works at https://<user>.github.io/<repo>/ whatever the repo is called.
  base: './',
  plugins: [react(), csp()],
});
