// Copy of supabase/functions/notice-ai/json.ts (keep the two in step), for the
// office agent's reader when the API refuses to compile the answer schema.

// A JSON object out of a model's text answer: used when the answer is not held
// to a schema by the API (the Claude CLI gateway, and the Claude API when it
// refuses to compile a schema). Kept apart from cli.ts and claude.ts so both
// can use it without importing each other.

/** The instructions for an answer that must be one JSON object, held to the schema by its words only. */
export function jsonOnlySystem(system: string, schema: Record<string, unknown>): string {
  return `${system}\n\nAnswer with one JSON object only: no markdown fences, no words before or after it. `
    + 'Inside a JSON string, write a line break as \\n (never a real line break) and put a quotation in the typographic quotes “ and ” '
    + '(or escape a double quote as \\"), so the object parses. '
    + `It must match this JSON Schema:\n${JSON.stringify(schema)}`;
}

/** The answer stopped before its JSON object closed: it was cut off, not malformed. */
export class JsonCutOff extends Error {}

/**
 * The first JSON object in a text, made strict the way a model's long answer
 * needs (the written submission of 28 October 2026 failed on it): a line break
 * or tab inside a string escaped, a double quote inside a string that does not
 * end it (a quoted provision, "the supply") escaped, a backslash that starts no
 * escape kept as text, and a comma before a closing bracket dropped. Whether a
 * quote ends its string is read from what follows it: a key's quote is followed
 * by a colon, a value's by the end of its object or array, or by a comma and
 * then the next key or value. Anything after the object is left out.
 */
export function repairJson(s: string): string {
  const a = s.indexOf('{');
  if (a < 0) throw new Error('no JSON object');
  const ws = (i: number) => { while (i < s.length && /\s/.test(s[i])) i++; return i; };
  // Containers open at this point; an object notes whether its next string is a key.
  const stack: { t: '{' | '['; key: boolean }[] = [];
  let out = '';
  let inStr = false;
  let isKey = false;
  const ends = (j: number): boolean => {
    const k = ws(j);
    const c = s[k];
    if (c === undefined) return true;
    if (isKey) return c === ':';
    const top = stack[stack.length - 1];
    if (!top) return true;
    if (c === (top.t === '{' ? '}' : ']')) return true;
    if (c !== ',') return false;
    const n = ws(k + 1);
    const d = s[n];
    if (top.t === '[') return d !== undefined && (/["{[\]\-0-9]/.test(d) || /^(?:true|false|null)\b/.test(s.slice(n, n + 6)));
    // In an object, a value's comma is followed by the next key and its colon.
    return d === '}' || (d === '"' && /^"(?:[^"\\]|\\.)*"\s*:/.test(s.slice(n, n + 300)));
  };
  for (let i = a; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (ch === '\\') {
        const nx = s[i + 1];
        if (nx === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) { out += s.slice(i, i + 6); i += 5; }
        else if (nx !== undefined && '"\\/bfnrt'.includes(nx)) { out += ch + nx; i++; }
        else out += '\\\\';
      } else if (ch === '"') {
        if (ends(i + 1)) { inStr = false; out += ch; } else out += '\\"';
      } else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (ch < ' ') out += `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
      else out += ch;
      continue;
    }
    const top = stack[stack.length - 1];
    if (ch === '"') {
      inStr = true;
      isKey = top?.t === '{' && top.key;
      out += ch;
    } else if (ch === '{' || ch === '[') {
      stack.push({ t: ch, key: ch === '{' });
      out += ch;
    } else if (ch === '}' || ch === ']') {
      stack.pop();
      out += ch;
      if (!stack.length) return out;
    } else if (ch === ':') {
      if (top) top.key = false;
      out += ch;
    } else if (ch === ',') {
      const c = s[ws(i + 1)];
      if (c === '}' || c === ']') continue;
      if (top?.t === '{') top.key = true;
      out += ch;
    } else out += ch;
  }
  throw new JsonCutOff('the JSON object does not close');
}

/** The JSON object in a text answer: fences and any words around it are dropped, and a long answer's slips mended. */
export function jsonFromText(text: string): unknown {
  const t = text.replace(/^﻿/, '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(t); } catch { /* look inside */ }
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(t.slice(a, b + 1)); } catch { /* mend it */ }
  }
  return JSON.parse(repairJson(t));
}

