/* eslint-disable @typescript-eslint/no-explicit-any -- database answers are untyped */
// The CAPTCHA service key, saved once in GST Keeper (Settings → GST Keeper
// Helper → CAPTCHA key; duty helper_captcha_key_manage, Supabase Vault) and
// read by a paired PC: the database function helper_captcha_key_for_device
// answers only the GST Keeper extension's paired device key (x-gst-device),
// so a PC that is not paired, or whose pairing was revoked, gets nothing.
//
// The Helper reads it at start and every hour (and on demand), keeps a copy
// on this PC encrypted with Windows' own protection (safeStorage, DPAPI), and
// drops it when the PC has no device key or the database refuses the key.
//
// A FastCaptcha key lets the Helper solve GST portal login images directly.
// Other CAPTCHA extensions can receive the key through an adapter below,
// keyed by their Chrome Web Store id.
import { safeStorage } from 'electron';
import log from 'electron-log/main';
import fs from 'node:fs';
import path from 'node:path';
import type { ExtHost } from './extHost';
import { extraMeta } from './extras';

export interface CaptchaKey { provider: string | null; key: string; masked: string | null; savedAt: string | null }
export interface CaptchaKeyState { key: CaptchaKey | null; checkedAt: number | null; error: string | null; source: 'database' | 'cache' | null }
export interface CaptchaSolveResult { attempted: boolean; text?: string; retryable?: boolean }

/**
 * Chrome Web Store id → the storage items that put the key into that
 * extension's own settings. Empty on purpose: the extension is not known yet.
 * Example shape: 'abcdefghijklmnopabcdefghijklmnop': (k) => ({ apiKey: k.key }).
 */
export const CAPTCHA_ADAPTERS: Record<string, (k: CaptchaKey) => Record<string, any>> = {};

const HOUR = 60 * 60_000;

export class CaptchaKeyStore {
  state: CaptchaKeyState = { key: null, checkedAt: null, error: null, source: null };
  private timer: NodeJS.Timeout | null = null;
  private file: string;

  constructor(private ext: ExtHost, private extras: () => ExtHost[], dataDir: string, private onChange?: () => void,
    private adapters: Record<string, (k: CaptchaKey) => Record<string, any>> = CAPTCHA_ADAPTERS) {
    this.file = path.join(dataDir, 'captcha-key.bin');
  }

  start() {
    this.loadCache();
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), HOUR);
  }
  stop() { if (this.timer) clearInterval(this.timer); }

  /** Solve one GST portal login image with the saved FastCaptcha key. */
  async solveLoginImage(image: string): Promise<CaptchaSolveResult> {
    const saved = this.state.key;
    if (!saved || (saved.provider && !/^fast[\s-]*captcha(?:\.org)?$/i.test(saved.provider))) return { attempted: false };
    if (!/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(image) || image.length > 2_000_000) {
      return { attempted: false };
    }
    try {
      // No portal cookies are needed. Node's network stack also avoids a stalled
      // Electron browser session preventing an otherwise reachable API call.
      const response = await fetch('https://fastcaptcha.org/api/v1/ocr/', {
        method: 'POST',
        headers: { 'X-API-Key': saved.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ base64_image: image }),
        signal: AbortSignal.timeout(15_000),
      });
      const result = await response.json() as { success?: boolean; text?: string };
      if (!response.ok || !result.success || !result.text?.trim()) {
        log.warn('FastCaptcha could not solve the GST login image:', response.status);
        return { attempted: true, retryable: response.status === 429 || response.status >= 500 };
      }
      log.info('FastCaptcha solved a GST login image');
      return { attempted: true, text: result.text.trim() };
    } catch (error) {
      log.warn('FastCaptcha request failed:', (error as Error).message);
      return { attempted: true, retryable: true };
    }
  }

  private config(): { url: string; anon: string } | null {
    try {
      const src = fs.readFileSync(path.join(this.ext.extDir, 'config.js'), 'utf8');
      const url = (/SUPABASE_URL\s*:\s*'([^']+)'/.exec(src) || [])[1];
      const anon = (/SUPABASE_ANON_KEY\s*:\s*'([^']+)'/.exec(src) || [])[1];
      return url && anon ? { url, anon } : null;
    } catch { return null; }
  }

  private loadCache() {
    try {
      if (!safeStorage.isEncryptionAvailable() || !fs.existsSync(this.file)) return;
      const k = JSON.parse(safeStorage.decryptString(fs.readFileSync(this.file)));
      if (k && typeof k.key === 'string' && k.key) { this.state = { ...this.state, key: k, source: 'cache' }; this.apply(); }
    } catch (e) { log.warn('captcha key cache unreadable:', (e as Error).message); this.drop(); }
  }

  private saveCache(k: CaptchaKey) {
    try {
      if (!safeStorage.isEncryptionAvailable()) return; // kept in memory only
      fs.writeFileSync(this.file, safeStorage.encryptString(JSON.stringify(k)));
    } catch (e) { log.warn('captcha key cache not saved:', (e as Error).message); }
  }

  private drop() {
    this.state = { ...this.state, key: null, source: null };
    try { fs.rmSync(this.file, { force: true }); } catch { /* ignore */ }
  }

  /** Reads the key from GST Keeper now. */
  async refresh(): Promise<CaptchaKeyState> {
    const deviceKey = this.ext.getLocal('gstk_device_key');
    const cfg = this.config();
    if (!deviceKey || !cfg) {
      this.drop();
      this.state = { ...this.state, checkedAt: Date.now(), error: !cfg ? 'no database address in the extension' : 'this PC is not paired yet (open GST Keeper in Chrome and sign in)' };
      this.onChange?.();
      return this.state;
    }
    try {
      const r = await this.ext.ses.fetch(`${cfg.url.replace(/\/+$/, '')}/rest/v1/rpc/helper_captcha_key_for_device`, {
        method: 'POST',
        headers: { apikey: cfg.anon, authorization: `Bearer ${cfg.anon}`, 'content-type': 'application/json', 'x-gst-device': String(deviceKey) },
        body: '{}',
      });
      const text = await r.text();
      if (r.status === 401 || r.status === 403) {
        this.drop();
        this.state = { ...this.state, checkedAt: Date.now(), error: 'GST Keeper refused this PC (pairing revoked or ended): pair again' };
      } else if (r.status === 404) {
        // The database does not have the function yet (its SQL is not run): keep any copy, say so.
        this.state = { ...this.state, checkedAt: Date.now(), error: 'GST Keeper does not keep a CAPTCHA key yet' };
      } else if (!r.ok) {
        this.state = { ...this.state, checkedAt: Date.now(), error: `GST Keeper answered ${r.status}` };
      } else {
        const v = text ? JSON.parse(text) : null;
        if (!v || !v.key) {
          this.drop();
          this.state = { ...this.state, checkedAt: Date.now(), error: null };
        } else {
          const k: CaptchaKey = { provider: v.provider ?? null, key: String(v.key), masked: v.masked ?? null, savedAt: v.saved_at ?? null };
          this.state = { key: k, checkedAt: Date.now(), error: null, source: 'database' };
          this.saveCache(k);
          this.apply();
        }
      }
    } catch (e) {
      // Offline: keep the copy on this PC.
      this.state = { ...this.state, checkedAt: Date.now(), error: 'could not reach GST Keeper: ' + (e as Error).message };
    }
    log.info('captcha key:', this.state.key ? `${this.state.key.provider || 'saved'} ${this.state.key.masked || ''} (${this.state.source})` : 'none', this.state.error ? `— ${this.state.error}` : '');
    this.onChange?.();
    return this.state;
  }

  /** Writes the key into each added extension that has an adapter. Returns how many. */
  apply(): number {
    const k = this.state.key;
    if (!k) return 0;
    let n = 0;
    for (const x of this.extras()) {
      const id = extraMeta(x.extDir)?.sourceId;
      const adapter = id ? this.adapters[id] : undefined;
      if (!adapter) continue;
      try { x.setStorage('local', adapter(k)); n++; } catch (e) { log.warn('captcha key adapter failed for', x.name, (e as Error).message); }
    }
    return n;
  }

  line(): string {
    const s = this.state;
    if (s.key) return `CAPTCHA key: ${[s.key.provider, s.key.masked].filter(Boolean).join(' ') || 'saved'}${s.source === 'cache' ? ' (copy on this PC)' : ''}`;
    if (s.error) return 'CAPTCHA key: none (' + s.error + ')';
    return s.checkedAt ? 'CAPTCHA key: none saved in GST Keeper' : 'CAPTCHA key: checking…';
  }
}
