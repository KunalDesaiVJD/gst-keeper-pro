// The Edge Functions every licensed firm runs (white-label Phase 3 / 4): the list in
// .github/workflows/edge-functions.yml plus gst-assistant. queue-notice-alerts waits
// until notice alerts go live (notice_settings.alerts_mode).
export const EDGE_FUNCTIONS = [
  'ai-key', 'auth-session', 'bu-confirm-code', 'client-password-reset', 'doc-open',
  'engagement-letter', 'gst-assistant', 'gst-push', 'notice-ai', 'notice-appeal-ai',
  'notice-link-ai', 'push-notify', 'queue-gst-reminders', 'send-gst-email',
];
