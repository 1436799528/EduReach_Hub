export type CbtShortcutAction =
  | { type: 'answer'; option: number }
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'review' }
  | { type: 'submit' }
  | { type: 'calculator' };

/** A-D answers, N/P navigation, R review, S submit prompt, Y calculator. */
export function resolveCbtShortcut(key: string, calculatorAllowed: boolean): CbtShortcutAction | null {
  const normalized = key.toLowerCase();
  if (/^[a-d]$/.test(normalized)) return { type: 'answer', option: normalized.charCodeAt(0) - 97 };
  if (/^[1-4]$/.test(key)) return { type: 'answer', option: Number(key) - 1 };
  if (normalized === 'n' || key === 'ArrowRight') return { type: 'next' };
  if (normalized === 'p' || key === 'ArrowLeft') return { type: 'previous' };
  if (normalized === 'r') return { type: 'review' };
  if (normalized === 's') return { type: 'submit' };
  if (normalized === 'y' && calculatorAllowed) return { type: 'calculator' };
  return null;
}

/** Don't steal typing, focus-control, dialog, or assistive-technology input. */
export function isCbtShortcutContextSafe(target: HTMLElement | null, modifiers: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; repeat: boolean }): boolean {
  if (modifiers.altKey || modifiers.ctrlKey || modifiers.metaKey || modifiers.shiftKey || modifiers.repeat) return false;
  if (!target) return true;
  if (target.isContentEditable) return false;
  return !target.closest('input,textarea,select,button,a,[role="dialog"],[role="tablist"],[role="textbox"],[contenteditable="true"]');
}
