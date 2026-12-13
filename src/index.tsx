import './index.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import {
  PURGE_TIMEOUT_MS,
  purgeNativeServiceWorkerIfNeeded,
} from './services/updates/nativeShell';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}
const rootContainer: HTMLElement = rootElement;

// NOTE: Service worker registration lives in useServiceWorker() (React hook);
// PWA install-prompt listeners live in /boot.js (loaded from <head>, external so
// a strict Content-Security-Policy can be used in production).

function renderApp(): void {
  try {
    const root = ReactDOM.createRoot(rootContainer);
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  } catch (err) {
    console.error("React Render Crash:", err);
    if (window.onerror) {
      window.onerror(String(err), "index.tsx", 0, 0, err as Error);
    }
  }
}

/**
 * The APK embeds the web bundle, so the native shell must not be controlled by
 * a PWA service worker (it would keep serving the pre-install bundle). Purge
 * any old registration before mounting; never let a slow storage API block the
 * boot screen for more than a moment.
 */
async function bootstrap(): Promise<void> {
  const outcome = await Promise.race([
    purgeNativeServiceWorkerIfNeeded(),
    new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), PURGE_TIMEOUT_MS)),
  ]);
  if (outcome === 'reloading') return;
  renderApp();
}

void bootstrap();
