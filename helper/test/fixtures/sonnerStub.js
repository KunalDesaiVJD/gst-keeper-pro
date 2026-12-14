// Test stand-in for 'sonner' when src/lib/helperBridge.ts is bundled for the e2e check.
const record = (kind) => (msg, o) => { (window.__toasts = window.__toasts || []).push([kind, msg, o && o.description]); };
export const toast = Object.assign(record('info'), { error: record('error'), warning: record('warning'), success: record('success') });
