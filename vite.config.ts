import fs from 'fs';
import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Single source of truth for the app version (also read by Gradle and the
 * release publisher). Stamped into the bundle so the running client can report
 * exactly which build it is — that is what the updater compares against the
 * server's release manifest.
 */
function readAppVersion(): { version: string; versionCode: number } {
  try {
    const raw = fs.readFileSync(path.resolve(process.cwd(), 'version.json'), 'utf-8');
    const parsed = JSON.parse(raw) as {
      version?: string;
      android?: { versionCode?: number };
    };
    return {
      version: typeof parsed.version === 'string' && parsed.version ? parsed.version : '0.0.0-dev',
      versionCode:
        typeof parsed.android?.versionCode === 'number' ? parsed.android.versionCode : 0,
    };
  } catch {
    return { version: '0.0.0-dev', versionCode: 0 };
  }
}

const appVersion = readAppVersion();
// CI passes the commit SHA; a local build gets a timestamp instead. The build
// id is informational (the updater compares versions), but it makes "which
// build is this device actually running?" answerable from Settings.
const appBuildId = process.env.GIT_SHA || process.env.APP_BUILD_ID || String(Date.now());
const appBuildTime = new Date().toISOString();

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');

    // API origin is baked at build time. Production builds default to a
    // same-origin deployment (""), so a bundle can never accidentally ship a
    // developer's localhost URL; pass VITE_API_URL explicitly for a split
    // origin. Dev keeps using .env / the shell env (e.g. http://localhost:8080).
    const explicitApiUrl = process.env.VITE_API_URL;
    const apiUrl = explicitApiUrl !== undefined
      ? explicitApiUrl
      : (mode === 'production' ? '' : (env.VITE_API_URL || 'http://localhost:8080'));

    return {
      define: {
        __API_URL__: JSON.stringify(apiUrl),
        __APP_VERSION__: JSON.stringify(appVersion.version),
        __APP_VERSION_CODE__: JSON.stringify(appVersion.versionCode),
        __APP_BUILD_ID__: JSON.stringify(appBuildId),
        __APP_BUILD_TIME__: JSON.stringify(appBuildTime),
      },
      server: {
        port: 3000,
        host: '0.0.0.0',
        // The guide pages ("View Guide" → /how-to-use/<slug>) are rendered by the
        // Express API. On a same-origin production deploy that is the same server;
        // in dev the SPA runs on Vite, so proxy the guide path to the API origin.
        proxy: {
          '/how-to-use': {
            target: env.VITE_API_URL || 'http://localhost:8080',
            changeOrigin: true,
          },
        },
      },
      build: {
        minify: 'esbuild',
      },
      esbuild: {
        pure: mode === 'production' ? ['console.log', 'console.warn'] : [],
      },
      plugins: [
        tailwindcss(),
        react(),
        VitePWA({
          registerType: 'prompt',
          // Registration is handled by useRegisterSW() (virtual:pwa-register/react)
          // so there is exactly one registration path and no injected inline/script tag.
          injectRegister: null,
          manifest: false,
          strategies: 'injectManifest',
          srcDir: 'src',
          filename: 'sw.ts',
          injectManifest: {
            globPatterns: ['**/*.{js,css,html,ico,svg,woff2,webp,png}'],
            globIgnores: ['db-migrate.html'],
            maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
          },
        }),
      ],
      resolve: {
        alias: {
          '@': path.resolve(process.cwd(), './src'),
        }
      }
    };
});