import { useEffect, useId, useRef } from 'react';

/**
 * Shared modal/dialog accessibility.
 *
 * Every overlay in the app was a plain div: no dialog role, no accessible name,
 * focus stayed on the trigger behind the scrim, Tab walked into the background,
 * Escape did nothing, the page behind scrolled and focus was never returned.
 *
 * This hook owns all of that in one place:
 *   - role="dialog" + aria-modal="true" + aria-labelledby (or aria-label)
 *   - initial focus moves into the panel (first focusable, or the panel itself)
 *   - Tab / Shift+Tab wrap inside the panel
 *   - Escape closes, but only for the topmost open dialog, and routes through
 *     the caller's onClose (so it always behaves like Cancel, never Submit)
 *   - document body scroll is locked while any dialog is open
 *   - focus returns to the element that opened the dialog on close/unmount
 *
 * Only the topmost dialog in the stack reacts to Escape/Tab, so a nested
 * confirmation (appConfirm) closes before the dialog underneath it.
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** Visible, focusable descendants of the panel, in DOM order. */
function getFocusable(panel: HTMLElement): HTMLElement[] {
  const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter(el => {
    if (el.tabIndex < 0) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.hasAttribute('disabled')) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    // getClientRects() is empty for display:none descendants; in jsdom it is
    // always empty, which simply means "focus the panel" in unit tests.
    return el.getClientRects().length > 0;
  });
}

/** Dialogs currently mounted, bottom -> top. Escape/Tab only act on the top. */
const dialogStack: symbol[] = [];

// Body scroll lock is reference-counted so a nested dialog (e.g. appConfirm
// opened from inside another modal) cannot unlock the page when it closes.
let scrollLockCount = 0;
let savedBodyOverflow = '';
let savedBodyPaddingRight = '';

function lockBodyScroll() {
  if (scrollLockCount === 0) {
    const body = document.body;
    savedBodyOverflow = body.style.overflow;
    savedBodyPaddingRight = body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    if (scrollbarWidth > 0 && scrollbarWidth < 50) {
      const currentPadding = parseFloat(window.getComputedStyle(body).paddingRight) || 0;
      body.style.paddingRight = currentPadding + scrollbarWidth + 'px';
    }
    body.style.overflow = 'hidden';
  }
  scrollLockCount += 1;
}

function unlockBodyScroll() {
  if (scrollLockCount === 0) return;
  scrollLockCount -= 1;
  if (scrollLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
    document.body.style.paddingRight = savedBodyPaddingRight;
  }
}

export interface UseDialogA11yOptions {
  /** Whether the dialog is currently rendered. */
  open: boolean;
  /** Close handler. When provided, Escape calls it (cancel semantics). */
  onClose?: () => void;
  /** Optional explicit id for the naming element; generated when omitted. */
  titleId?: string;
  /** Use aria-label instead of aria-labelledby when the title has no id. */
  ariaLabel?: string;
  /** Element to receive initial focus instead of the first focusable. */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
}

export interface DialogA11yProps {
  role: 'dialog';
  'aria-modal': true;
  'aria-labelledby'?: string;
  'aria-label'?: string;
  tabIndex: -1;
}

export interface DialogA11y {
  /** Attach to the dialog panel element (the one with role="dialog"). */
  ref: React.RefObject<HTMLDivElement | null>;
  /** Id generated for the title; put it on the heading that names the dialog. */
  titleId: string;
  /** Spread onto the dialog panel element. */
  dialogProps: DialogA11yProps;
}

/**
 * @example
 * const dialog = useDialogA11y({ open: isOpen, onClose });
 * return (
 *   <div className="fixed inset-0 ...">
 *     <div ref={dialog.ref} {...dialog.dialogProps} className="...">
 *       <h2 id={dialog.titleId}>Title</h2>
 *     </div>
 *   </div>
 * );
 */
export function useDialogA11y({
  open,
  onClose,
  titleId: providedTitleId,
  ariaLabel,
  initialFocusRef,
}: UseDialogA11yOptions): DialogA11y {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const instanceId = useRef<symbol>(Symbol('dialog'));
  // Captured during render, i.e. before React commits the dialog. At that point
  // an `autoFocus` input has not stolen focus yet, so this is reliably the
  // trigger. (Capturing in the effect would record the autoFocus input, and the
  // close handler would then try to restore focus to a removed node.)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  if (open && previouslyFocusedRef.current === null) {
    previouslyFocusedRef.current = document.activeElement as HTMLElement | null;
  }
  const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const titleId = providedTitleId ?? 'dialog-title-' + generatedId;

  // render (callers pass inline arrows whose identity changes constantly).
  // render (callers pass inline arrows whose identity changes constantly).
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    const panel = panelRef.current;
    if (!panel) return;

    const id = instanceId.current;
    dialogStack.push(id);

    // StrictMode runs mount -> cleanup -> mount in development: the render-time
    // capture is cleared by the first cleanup, so refill it from the element
    // that cleanup just restored focus to.
    if (previouslyFocusedRef.current === null) {
      previouslyFocusedRef.current = document.activeElement as HTMLElement | null;
    }

    // Move focus into the dialog. If something inside already grabbed focus
    // (an autoFocus input), leave it alone.
    if (initialFocusRef?.current) {
      initialFocusRef.current.focus({ preventScroll: true });
    } else if (!panel.contains(document.activeElement)) {
      const focusables = getFocusable(panel);
      (focusables[0] ?? panel).focus({ preventScroll: true });
    }

    lockBodyScroll();

    const isTopmost = () => dialogStack[dialogStack.length - 1] === id;

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopmost()) return;

      if (event.key === 'Escape') {
        if (!onCloseRef.current || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') return;

      const focusables = getFocusable(panel);
      if (focusables.length === 0) {
        event.preventDefault();
        panel.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (!active || !panel.contains(active) || active === panel) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    // Capture phase: Escape/Tab are handled even if a child stopPropagation()s
    // (the search/filter inputs in several dialogs do).
    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const stackIndex = dialogStack.indexOf(id);
      if (stackIndex !== -1) dialogStack.splice(stackIndex, 1);
      unlockBodyScroll();

      // Return focus to the trigger, if it is still in the document.
      const previouslyFocused = previouslyFocusedRef.current;
      if (previouslyFocused && typeof previouslyFocused.focus === 'function' && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
      previouslyFocusedRef.current = null;
    };
    // Only `open` should (re)initialise a dialog. titleId/initialFocusRef are
    // stable for a given dialog instance, callbacks are read through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return {
    ref: panelRef,
    titleId,
    dialogProps: ariaLabel
      ? { role: 'dialog', 'aria-modal': true, 'aria-label': ariaLabel, tabIndex: -1 }
      : { role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, tabIndex: -1 },
  };
}

export default useDialogA11y;
