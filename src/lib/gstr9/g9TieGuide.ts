// The short guide for the GSTR-9C cells the GST portal checks against the filed GSTR-9: 5Q
// (annul_turn_decl), 7F (tax_turn_annul), 9Q (tot_amt_paid), 12E / 14S (the ITC claimed, 7J).
// Shared by the cell's badge pop-over, the sign-off panel and the Portal JSON tab, so every screen
// says the same few words. Pure; no I/O.
//
// From 10 Dec 2026 these come only from the filed GSTR-9 pulled from the portal and cannot be typed
// (filedG9Ties.ts); a working locked before keeps the figures typed into 5Q / 9Q (`legacy`).

export type G9TieKey =
  | 'gstr9c.g9filed.5Q' | 'gstr9c.g9filed.9Q' | 'gstr9c.g9filed.7F' | 'gstr9c.g9filed.12E'
  | 'gstr9c.5Q' | 'gstr9c.9Q';
const KEYS: readonly string[] = ['gstr9c.g9filed.5Q', 'gstr9c.g9filed.9Q', 'gstr9c.g9filed.7F', 'gstr9c.g9filed.12E', 'gstr9c.5Q', 'gstr9c.9Q'];
export const isG9TieKey = (k: string): k is G9TieKey => KEYS.includes(k);

export type G9TieCell = '5Q' | '7F' | '9Q' | '12E';

export interface G9TieGuide {
  /** The cell it is about. */
  cell: G9TieCell;
  /** The 9C table the cell is in (for "Go to"). */
  table: '5' | '7' | '9' | '12';
  /** One line: why the cell needs attention. */
  why: string;
  /** Two or three short steps. */
  steps: string[];
}

const CELL: Record<string, { cell: G9TieCell; table: G9TieGuide['table']; what: string; name: string }> = {
  '5Q': { cell: '5Q', table: '5', what: '5N + Table 10 − Table 11', name: 'turnover' },
  '7F': { cell: '7F', table: '7', what: '4N − 4G − 4G1 + Table 10 − Table 11', name: 'taxable turnover' },
  '9Q': { cell: '9Q', table: '9', what: 'Table 9 paid (cash + ITC) + Table 14 paid, per head', name: 'amount paid' },
  '12E': { cell: '12E', table: '12', what: '7J (also 14S)', name: 'ITC claimed' },
};

export function g9TieGuide(key: G9TieKey, legacy = false): G9TieGuide {
  const c = CELL[key.slice(key.lastIndexOf('.') + 1)] ?? CELL['5Q'];
  if (key.startsWith('gstr9c.g9filed.')) {
    if (legacy) {
      return {
        cell: c.cell, table: c.table,
        why: `The portal matches ${c.cell} with your filed GSTR-9 to the paisa.`,
        steps: ['Open the filed GSTR-9 (PDF).', `Type its ${c.what} in ${c.cell}, or click “Same as filed” if it shows the figure below.`],
      };
    }
    return {
      cell: c.cell, table: c.table,
      why: `The portal matches ${c.cell} with your filed GSTR-9 to the paisa, so it is read from the portal and cannot be typed.`,
      steps: [
        'Press “Pull filed GSTR-9” above the GSTR-9C tables and type the CAPTCHA on the portal tab.',
        `${c.cell} then holds the filed return's ${c.what}.`,
      ],
    };
  }
  return {
    cell: c.cell, table: c.table,
    why: `${c.cell} was typed over and no longer equals the filed GSTR-9; the portal will refuse it.`,
    steps: [`Reset ${c.cell} (↺ on the row), then confirm it from the filed GSTR-9.`],
  };
}
