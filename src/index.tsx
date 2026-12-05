import './index.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

// NOTE: Service worker registration lives in useServiceWorker() (React hook);
// PWA install-prompt listeners live in /boot.js (loaded from <head>, external so
// a strict Content-Security-Policy can be used in production).

try {
  const root = ReactDOM.createRoot(rootElement);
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