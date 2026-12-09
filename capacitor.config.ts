import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.gracewood.industry',
  appName: 'Grace Wood Industry',
  webDir: 'dist',
  // production: the Android app talks to the same server as the website over
  // HTTPS (mixed content is blocked by the WebView, so the API must be https).
  server: {
    androidScheme: 'https',
  },
  plugins: {
    // Capacitor 8's SystemBars injects CSS before documentElement exists on
    // some WebView/API combinations, logging "Cannot read properties of null".
    // Native inset handling lets the WebView's own env(safe-area-inset-*)
    // values drive layout and avoids that startup-only console error.
    SystemBars: {
      insetsHandling: 'native',
    },
  },
};

export default config;