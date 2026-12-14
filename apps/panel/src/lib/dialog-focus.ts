'use client';

import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Where Tab (or Shift+Tab) moves focus inside a dialog: wraps from the last element to the first
 * and back, and pulls focus that escaped the dialog back in. Null leaves the browser default.
 */
export function trapTarget<T>(
  focusables: readonly T[],
  active: T | null,
  shift: boolean,
): T | null {
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (first === undefined || last === undefined) return null;
  const index = active === null ? -1 : focusables.indexOf(active);
  if (index === -1) return shift ? last : first;
  if (!shift && index === focusables.length - 1) return first;
  if (shift && index === 0) return last;
  return null;
}

function focusablesIn(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE));
}

/**
 * Modal dialog focus: moves focus into the dialog (the `initial` element, else its first control),
 * keeps Tab inside it, closes on Escape unless `pending`, and gives focus back to the element that
 * had it before the dialog opened, or to the element with id `returnFocusId` when the dialog was
 * not opened by a control (it followed an answer of the API). A change of `focusKey` (another
 * step of the same dialog) focuses the step's first control again.
 */
export function useDialogFocus(
  containerRef: RefObject<HTMLElement | null>,
  options: {
    readonly pending: boolean;
    readonly onEscape: () => void;
    readonly initialRef?: RefObject<HTMLElement | null>;
    readonly focusKey?: string | number | null;
    readonly returnFocusId?: string;
  },
): void {
  const { pending, onEscape, initialRef, focusKey, returnFocusId } = options;
  const returnIdRef = useRef(returnFocusId);
  returnIdRef.current = returnFocusId;
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (event: KeyboardEvent) => {
      const container = containerRef.current;
      if (!container) return;
      if (event.key === 'Escape') {
        if (!pendingRef.current) escapeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const target = trapTarget(focusablesIn(container), active, event.shiftKey);
      if (target) {
        event.preventDefault();
        target.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const named = returnIdRef.current ? document.getElementById(returnIdRef.current) : null;
      const target = named ?? previous;
      if (target?.isConnected) target.focus();
    };
  }, [containerRef]);

  // A dialog can open while its controls are still disabled (it follows an answer whose action
  // is still finishing): focus lands once they are enabled, unless focus is already inside.
  const focusedKeyRef = useRef<{ readonly key: typeof focusKey } | null>(null);
  useEffect(() => {
    const container = containerRef.current;
    if (!container || pending) return;
    const sameStep = focusedKeyRef.current !== null && focusedKeyRef.current.key === focusKey;
    if (sameStep && container.contains(document.activeElement)) return;
    const wanted = initialRef?.current;
    const target =
      wanted && !wanted.matches(':disabled') ? wanted : (focusablesIn(container)[0] ?? container);
    target.focus();
    if (document.activeElement === target) focusedKeyRef.current = { key: focusKey };
  }, [containerRef, initialRef, focusKey, pending]);
}
