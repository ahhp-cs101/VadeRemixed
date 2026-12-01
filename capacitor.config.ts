import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.vade.clinicalreader',
  appName: 'Vade',
  webDir: 'dist',
  backgroundColor: '#0B0E11',
  android: {
    allowMixedContent: false,
    backgroundColor: '#0B0E11',
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',
  },
  plugins: {
    SystemBars: {
      insetsHandling: 'css',
      initialViewportFitValueHint: 'cover',
    },
  },
};

export default config;
