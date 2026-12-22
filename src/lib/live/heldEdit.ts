// What a person is in the middle of typing, before the screen's own save knows
// of it: a box with a draft in it, or an open window with a box in it. A live
// change waits until they leave it, so nothing changes under their hands
// (docs/LIVE_UPDATES.md). The value a box held when it was entered is
// remembered on focus.
type Box = HTMLInputElement | HTMLTextAreaElement;
const TYPED = new Set(['text', 'number', 'search', 'tel', 'email', 'url', 'date', 'month', '']);
const isBox = (el: Element | null): el is Box =>
  (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TYPED.has(el.type))) && !el.readOnly && !el.disabled;

let entered: { box: Box; value: string } | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    const el = e.target as Element | null;
    entered = isBox(el) ? { box: el, value: el.value } : null;
  }, true);
}

const draftBox = (): Box | null => {
  const el = document.activeElement;
  if (!isBox(el)) return null;
  // A grid cell exists only while it is being typed in (its first key is already in it).
  if (el.dataset.liveDraft !== undefined) return el;
  return entered?.box === el && entered.value === el.value ? null : el;
};

/** Something typed is not handed to the screen yet. */
export function heldEdit(): boolean {
  if (draftBox()) return true;
  return [...document.querySelectorAll('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')]
    .some((d) => !!d.querySelector('textarea:not([readonly]):not([disabled]), input:not([readonly]):not([disabled]):not([type="search"])'));
}

/** The draft in the box being typed in, with the box's name. */
export function typedDraft(): { name: string; value: string } | null {
  const el = draftBox();
  if (!el || !el.value.trim()) return null;
  return { name: el.getAttribute('aria-label') || el.labels?.[0]?.textContent?.trim() || el.placeholder || 'figure', value: el.value };
}
