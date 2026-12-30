/** The characters a GSTR-9C reason may hold (the utility's HASH_REGEX), and a reason rewritten in them. */
export const REASON_CHARS_REGEX = /^[a-zA-Z0-9(),'.+-_&/ ]*$/;
export const REASON_CHAR = /[a-zA-Z0-9(),'.+-_&/ ]/;

const REPLACE: Array<[RegExp, string]> = [
  [/₹\s?/g, 'Rs. '],
  [/%/g, ' percent'],
  [/[–—−‐‑]/g, '-'],
  [/[‘’`´]/g, "'"],
  [/[“”"]/g, "'"],
  [/…/g, '...'],
  [/×/g, 'x'],
  [/#/g, 'No.'],
  [/[!|]/g, '.'],
  [/\t/g, ' '],
  [/[*$~{}]/g, ''],
];

/**
 * A reason rewritten in the characters the utility accepts: ₹ → "Rs.", % → "percent",
 * dashes and quotes to their plain forms; anything else outside HASH_REGEX is dropped.
 * Line breaks are kept (each line is a reason).
 */
export function cleanReasonText(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      let l = line;
      REPLACE.forEach(([re, to]) => { l = l.replace(re, to); });
      return [...l].filter((ch) => REASON_CHAR.test(ch)).join('').replace(/ {2,}/g, ' ').trim();
    })
    .join('\n');
}
