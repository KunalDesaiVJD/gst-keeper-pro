import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";
import { VitePWA } from "vite-plugin-pwa";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [
    react(),
    mode === "development" && componentTagger(),
    // The phone app (PWA, 19 Dec 2026): installable on iPhone and Android.
    // The service worker keeps the app shell (and the build a tab runs) and
    // waits for "New version ready · Reload" (registerType 'prompt',
    // src/components/pwa/UpdatePrompt.tsx). It never caches the database:
    // Supabase (/rest/v1, /functions/v1, /storage/v1, realtime) always goes to
    // the network, so nothing a person reads is kept on the phone by it.
    // No firm name here: the manifest is the same for every firm (white label).
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      manifest: {
        id: "/",
        name: "GST Keeper",
        short_name: "GST Keeper",
        description: "GST practice management for chartered accountants",
        theme_color: "#193366",
        background_color: "#f5f6f8",
        display: "standalone",
        orientation: "any",
        start_url: "/",
        scope: "/",
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        // Precached: the app shell only (the page, its entry script and
        // styles, icons), about 1 MB, so a deploy does not make every phone
        // download the whole app. Each screen's own file (hashed, never
        // changed) is kept the first time it opens (gstk-assets below), so a
        // screen opened before still opens offline and after a deploy.
        globPatterns: ["index.html", "assets/index-*.{js,css}", "icons/*.png", "favicon.png"],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        cleanupOutdatedCaches: true,
        // Phone notifications (Web Push, Phase 6): public/push-sw.js shows each
        // one and opens its link in the app when tapped (docs/LOGIN_SECURITY.md §12).
        importScripts: ["push-sw.js"],
        // A deep link (/notices/:id, /d/:id, /engagement/:token) opens the app's
        // own page; /d/:id is a page of the app that asks doc-open itself.
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/(rest|functions|storage|auth|realtime)\/v1\//],
        runtimeCaching: [
          // The app's own hashed files (same origin, /assets/ only). Never the
          // database: no rule here may match *.supabase.co or /rest|functions|storage/v1.
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/assets/"),
            handler: "CacheFirst",
            options: {
              cacheName: "gstk-assets",
              expiration: { maxEntries: 400, maxAgeSeconds: 30 * 24 * 3600 },
              cacheableResponse: { statuses: [200] },
            },
          },
          // Fonts.
          {
            urlPattern: ({ url }) => url.origin === "https://fonts.googleapis.com" || url.origin === "https://fonts.gstatic.com",
            handler: "CacheFirst",
            options: {
              cacheName: "gstk-fonts",
              expiration: { maxEntries: 20, maxAgeSeconds: 365 * 24 * 3600 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
