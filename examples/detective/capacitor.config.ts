import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Native shell for the detective game. The web build (dist/, base "/") is
 * served from capacitor://localhost; the dialogue API stays on augengine.com
 * (VITE_DETECTIVE_API at build time, CORS allow-listed on the server).
 *
 *   npm run build:native        # vite build with the API base baked in
 *   npx cap add ios             # once, on a Mac (or in the ios-detective workflow)
 *   npx cap sync ios && npx cap open ios
 */
const config: CapacitorConfig = {
  appId: "com.augengine.detective",
  appName: "Midnight Casebook",
  webDir: "dist",
  // Everything the game needs ships in the bundle; no live-reload server in release builds.
  server: { iosScheme: "capacitor", androidScheme: "https" },
  ios: {
    // Draw under the status bar; the page handles safe areas itself (env(safe-area-inset-*)).
    contentInset: "never",
    scrollEnabled: false,
    backgroundColor: "#07080c",
    preferredContentMode: "mobile",
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 0,
      launchAutoHide: false,
      backgroundColor: "#07080c",
      showSpinner: false,
    },
    StatusBar: { style: "DARK", overlaysWebView: true },
  },
};

export default config;
