import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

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