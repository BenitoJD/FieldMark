import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.gracewood.industry',
  appName: 'Grace Wood Industry',
  webDir: 'dist',
  // production: the Android app talks to the same server as the website
  server: {
    androidScheme: 'https',
  },
};

export default config;
