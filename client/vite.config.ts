import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

/**
 * Resolves the public site URL (for canonical / Open Graph tags, which must be
 * absolute). VITE_SITE_URL wins; on Vercel the production domain is used.
 */
function resolveSiteUrl(env: Record<string, string>): string {
  if (env.VITE_SITE_URL) return env.VITE_SITE_URL.replace(/\/+$/, '');
  if (env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return 'http://localhost:5173';
}

/** Fills `%SITE_URL%` placeholders in index.html. */
function siteUrlPlugin(siteUrl: string): Plugin {
  return {
    name: 'ludo-site-url',
    transformIndexHtml: (html) => html.replaceAll('%SITE_URL%', siteUrl),
  };
}

/**
 * Production builds must know where the game server is. On Vercel a missing or
 * malformed value fails the build instead of shipping a site that can't connect.
 */
function checkProductionEnv(env: Record<string, string>): void {
  const onVercel = env.VERCEL === '1';
  const problems: string[] = [];
  const server = env.VITE_SERVER_URL;
  if (!server) problems.push('VITE_SERVER_URL is not set (the game server URL, e.g. https://api.ludosocial.app)');
  else if (!/^https:\/\/[^/]+$/.test(server.replace(/\/+$/, ''))) {
    problems.push(`VITE_SERVER_URL must be an https origin with no path, got "${server}"`);
  }
  if (problems.length === 0) return;
  const message = `\n[ludo-social] Production build configuration:\n  - ${problems.join('\n  - ')}\n`;
  if (onVercel) throw new Error(message);
  console.warn(`${message}  (local build: continuing; the app will expect the server on its own origin)\n`);
}

export default defineConfig(({ mode, command }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env } as Record<string, string>;
  const serverUrl = env.VITE_DEV_SERVER_PROXY ?? 'http://localhost:3001';
  if (command === 'build' && mode === 'production') checkProductionEnv(env);

  return {
    plugins: [react(), tailwindcss(), siteUrlPlugin(resolveSiteUrl(env))],
    server: {
      port: 5173,
      strictPort: true,
      // In development the client talks to the game server through Vite, so
      // the socket is same-origin (works on phones over LAN with `dev:lan`).
      proxy: {
        '/socket.io': { target: serverUrl, ws: true, changeOrigin: true },
        '/health': { target: serverUrl, changeOrigin: true },
      },
    },
    preview: {
      port: 4173,
      strictPort: true,
    },
    build: {
      target: 'es2022',
      // Source maps are generated for debugging but not referenced by the shipped files.
      sourcemap: 'hidden',
      rollupOptions: {
        output: {
          // Stable vendor chunks cache across deploys; app code changes more often.
          manualChunks(id: string) {
            // Zod's global config must run inside the zod chunk, before any schema is built.
            if (id.endsWith('/online/lib/zodConfig.ts')) return 'zod';
            if (!id.includes('node_modules')) return undefined;
            if (/[\\/](react|react-dom|react-router|scheduler)[\\/]/.test(id)) return 'react';
            if (/[\\/](framer-motion|motion-dom|motion-utils)[\\/]/.test(id)) return 'motion';
            if (/[\\/](socket\.io-client|engine\.io-client|socket\.io-parser|engine\.io-parser|@socket\.io)[\\/]/.test(id)) {
              return 'socket';
            }
            if (/[\\/]zod[\\/]/.test(id)) return 'zod';
            return 'vendor';
          },
        },
      },
    },
  };
});
