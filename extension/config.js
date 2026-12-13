// Public config — the same publishable (anon) key your web app already ships.
// Access is governed by Supabase RLS, exactly as in the app.
// One firm's build (white-label Phase 2): `node scripts/build-extension.mjs` writes
// this file, the manifest's host permissions and the app-bridge matches for a
// firm's own database and domain. This copy is V. J. Desai & Co.'s.
globalThis.GSTK_CONFIG = {
  // The GST Keeper app this Chrome works with (its own domain first; the
  // others are its preview addresses). The app bridge answers only these.
  APP_ORIGINS: ['https://gst.vjdesai.com', 'https://gst-keeper-pro.vercel.app'],
  SUPABASE_URL: 'https://gcquafqxbykxkbexcdpy.supabase.co',
  SUPABASE_ANON_KEY:
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdjcXVhZnF4YnlreGtiZXhjZHB5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkzNjgzNjgsImV4cCI6MjA5NDk0NDM2OH0.xM-8n49ikkLJA_GCPxrm8fX324zMpoGzMVvrDGt-E3w',
};
