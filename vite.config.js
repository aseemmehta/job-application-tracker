import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Content-Security-Policy, added to the built page only (the dev server needs inline scripts).
// Includes 'wasm-unsafe-eval' for sql.js WebAssembly and worker-src blob: for pdfjs-dist worker.
const GOOGLE_CONNECT = [
  'https://www.googleapis.com',
  'https://oauth2.googleapis.com',
  'https://accounts.google.com/gsi/',
  'https://*.google-analytics.com',
  'https://*.analytics.google.com',
  'https://*.googletagmanager.com',
];

const BYOK_PROVIDER_CONNECT = [
  'https://api.deepseek.com',
  'https://api.openai.com',
  'https://api.anthropic.com',
  'https://generativelanguage.googleapis.com',
];

// Current BYOK mode is browser-direct and supports user-configured OpenAI-compatible endpoints.
// Until a same-origin server proxy exists, custom endpoints require a broad https: connect-src.
// Future server/proxy setup: remove ALLOW_CUSTOM_BYOK_HTTPS and route BYOK calls through your API origin.
const ALLOW_CUSTOM_BYOK_HTTPS = true;

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com/gsi/client https://www.googletagmanager.com/gtag/js",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "worker-src 'self' blob:",
  "img-src 'self' data: blob: https://*.google-analytics.com https://*.googletagmanager.com",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  `connect-src 'self' ${[...GOOGLE_CONNECT, ...BYOK_PROVIDER_CONNECT, ...(ALLOW_CUSTOM_BYOK_HTTPS ? ['https:'] : [])].join(' ')}`,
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
