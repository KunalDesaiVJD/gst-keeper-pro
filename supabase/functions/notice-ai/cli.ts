// The Claude CLI gateway: a Vercel function that runs the Claude command line
// on the firm's Claude subscription in a sandbox, GST Keeper's own since 29
// October 2026 (api/claude-cli.ts, the design of the firm's caflow gateway).
// One POST with a bearer secret:
//   {system, parts: [{kind: "text", text} | {kind: "storage", bucket, path, filename, mediaType}],
//    model: "sonnet", effort: "medium", timeoutMs}
// (always Sonnet at medium effort, ../_shared/aiModel.ts, whatever a request names;
// the gateway pins both too) answered {text, truncated?, model?} or {error}. No
// tokens are billed per call, so the usage carries none. Secrets:
// CLAUDE_CLI_GATEWAY_URL, CLAUDE_CLI_GATEWAY_SECRET, and CLAUDE_CLI_GATEWAY_FILES=1
// once the gateway is GST Keeper's own (it opens files of this project only).
//
// A typed PDF goes as its own text layer, page by page, so the quotes are
// checked against the same text (a long document, or the typed pages of a
// partly scanned one, the runner sends as text itself). A scan or a photo goes
// as where it is stored (a storage part, scan.ts) when the gateway opens files:
// GST Keeper's own gateway (api/claude-cli.ts) does, said by the secret
// CLAUDE_CLI_GATEWAY_FILES=1; otherwise it is read by the Claude API when
// ANTHROPIC_API_KEY is also set, else left with the reason needs_vision.

import { AI_CLI_MODEL, AI_EFFORT } from '../_shared/aiModel.ts';
import { scrub, type CallOutcome, type CallRequest, type CallUsage, type Caller } from './claude.ts';
import { jsonFromText, JsonCutOff, jsonOnlySystem } from './json.ts';
import { pagesAsText } from './pages.ts';

export { jsonFromText, JsonCutOff, repairJson } from './json.ts';

/** The start and end of an answer that could not be read, kept on the run to see why. */
export function rawSample(text: string, n = 300): string {
  const t = text.trim();
  return t.length <= 2 * n ? t : `${t.slice(0, n)} … ${t.slice(-n)}`;
}

export function cliSystem(req: CallRequest): string {
  return jsonOnlySystem(req.system, req.schema);
}

type GatewayPart = { kind: 'text'; text: string } | { kind: 'storage'; bucket: string; path: string; filename: string; mediaType: string };

/**
 * The request's content as the gateway's parts: text, and a scan or photo as
 * where it is stored when the gateway opens files (GST Keeper's own gateway);
 * null when there is nothing the gateway can read (a scan, files off).
 */
export function cliParts(req: CallRequest, files = false): GatewayPart[] | null {
  const parts: GatewayPart[] = [];
  if (req.file) {
    if (!files) return null;
    const { bucket, path, filename, mediaType, note } = req.file;
    parts.push({ kind: 'storage', bucket, path, filename, mediaType }, { kind: 'text', text: note });
  }
  for (const b of req.content) {
    if (b.type === 'text') parts.push({ kind: 'text', text: b.text });
    else if (b.type === 'document') {
      // The file itself goes as where it is stored.
      if (req.file) continue;
      const text = req.pdfText?.textLayer ? pagesAsText(req.pdfText) : null;
      if (!text) return null;
      parts.push({ kind: 'text', text });
    }
  }
  return parts;
}

export function cliCaller(opts: { url: string; secret: string; fetch?: typeof fetch; timeoutMs?: number; files?: boolean }): Caller {
  const f = opts.fetch ?? fetch;
  const c: Caller = async (req: CallRequest): Promise<CallOutcome> => {
    const what = req.what ?? 'the document';
    const model = AI_CLI_MODEL;
    const usage: CallUsage = { input_tokens: 0, output_tokens: 0, duration_ms: 0, request_id: null, status: 'ok', model: `claude-cli:${model}`, calls: 1 };
    const parts = cliParts(req, !!opts.files);
    if (!parts) {
      usage.calls = 0;
      return { ok: false, status: 'failed', reason: 'needs_vision', error: `${what[0].toUpperCase()}${what.slice(1)} is a scan with no text layer; the Claude CLI gateway in use reads text only (GST Keeper's own gateway, CLAUDE_CLI_GATEWAY_FILES, reads scans).`, usage };
    }
    if (parts.some((p) => p.kind === 'storage')) usage.read_from = 'scan';
    const started = Date.now();
    const timeoutMs = Math.max(30_000, Math.min(req.timeoutMs ?? opts.timeoutMs ?? 300_000, 300_000));
    let res: Response;
    try {
      res = await f(opts.url, {
        method: 'POST',
        signal: req.signal,
        headers: { Authorization: `Bearer ${opts.secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ system: cliSystem(req), parts, model, effort: AI_EFFORT, timeoutMs }),
      });
    } catch (e) {
      usage.duration_ms = Date.now() - started;
      usage.status = 'error';
      if (req.signal?.aborted) return { ok: false, status: 'retry', reason: 'timeout', error: `Reading ${what} took longer than this run had left; it is tried again in the next run.`, usage };
      return { ok: false, status: 'retry', reason: 'connection', error: `The Claude CLI gateway could not be reached: ${scrub(String((e as Error)?.message ?? e)).slice(0, 200)}`, usage };
    }
    usage.duration_ms = Date.now() - started;
    const body = await res.json().catch(() => ({})) as {
      text?: string; error?: string; truncated?: boolean; model?: string;
      usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
    };
    if (res.status === 401 || res.status === 403) {
      usage.status = 'error';
      return { ok: false, status: 'retry', reason: 'cli_auth', error: 'The Claude CLI gateway refused the CLAUDE_CLI_GATEWAY_SECRET.', usage, pause: 'cli_auth' };
    }
    if (!res.ok || typeof body.text !== 'string') {
      usage.status = 'error';
      const msg = scrub(String(body.error ?? `HTTP ${res.status}`)).slice(0, 300);
      const retry = res.status >= 500 || res.status === 429 || res.status === 408 || res.status === 0;
      return { ok: false, status: retry ? 'retry' : 'failed', reason: retry ? 'cli_unavailable' : 'cli_error', error: `The Claude CLI gateway: ${msg}`, usage };
    }
    if (body.model) usage.model = `claude-cli:${body.model}`;
    // Tokens: the gateway's own count when it sends one, else an estimate (about 4 characters a token).
    const u = body.usage;
    // Kept apart from input_tokens / output_tokens, which price a call: the subscription bills nothing.
    if (u && (Number(u.input_tokens) > 0 || Number(u.output_tokens) > 0)) {
      usage.tokens_in = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
      usage.tokens_out = Number(u.output_tokens) || 0;
    } else {
      usage.tokens_in = Math.ceil((cliSystem(req).length + JSON.stringify(parts).length) / 4);
      usage.tokens_out = Math.ceil((body.text?.length ?? 0) / 4);
      usage.estimated = true;
    }
    if (body.truncated) {
      usage.status = 'error';
      return { ok: false, status: 'failed', reason: 'max_tokens', error: 'The answer from the Claude CLI was cut off.', usage };
    }
    try {
      return { ok: true, json: jsonFromText(body.text), model: usage.model, usage };
    } catch (e) {
      usage.status = 'error';
      usage.raw_sample = rawSample(body.text);
      if (e instanceof JsonCutOff) {
        return { ok: false, status: 'failed', reason: 'max_tokens', error: 'The answer from the Claude CLI stopped before its end. Draft again, or ask for a shorter document in the guidance.', usage };
      }
      return { ok: false, status: 'failed', reason: 'bad_output', error: body.text.includes('{')
        ? 'The Claude CLI\'s answer could not be read as the expected JSON, even after mending it. Draft again.'
        : 'The Claude CLI answered in words, without the document. Draft again.', usage };
    }
  };
  c.backend = 'cli';
  c.files = !!opts.files;
  return c;
}

/** The CLI first; a scan (needs_vision) goes to the Claude API when there is one. */
export function cliWithApiForScans(cli: Caller, api: Caller | null): Caller {
  if (!api) return cli;
  const c: Caller = async (req) => {
    const out = await cli(req);
    return !out.ok && out.reason === 'needs_vision' ? api(req) : out;
  };
  c.backend = 'cli+api';
  c.files = cli.files;
  return c;
}
