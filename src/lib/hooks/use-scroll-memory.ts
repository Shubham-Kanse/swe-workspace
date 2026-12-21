import { type RefObject, useEffect } from 'react';

/**
 * Persist and restore `scrollTop` for a scrollable container across reloads and
 * asynchronous content hydration.
 */
export function useScrollMemory(
  ref: RefObject<HTMLElement | null>,
  storageKey: string | undefined,
  enabled = true,
) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !storageKey || !enabled) return;

    let restored = false;
    let savedTop = 0;
    try {
      const raw = Number(sessionStorage.getItem(storageKey));
      if (Number.isFinite(raw) && raw > 0) savedTop = raw;
      else restored = true;
    } catch {
      restored = true;
    }

    const tryRestore = () => {
      if (restored) return;
      const maxScroll = el.scrollHeight - el.clientHeight;
      if (maxScroll <= 0) return;
      el.dataset.restoringScroll = '1';
      el.scrollTop = Math.min(maxScroll, savedTop);
      requestAnimationFrame(() => {
        delete el.dataset.restoringScroll;
      });
      if (maxScroll >= savedTop - 2) restored = true;
    };

    tryRestore();

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(tryRestore) : null;
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);

    // Stop forcing restoration once the user manually scrolls or after hydration settles.
    const settleTimer = window.setTimeout(() => {
      restored = true;
    }, 1500);

    const onScroll = () => {
      restored = true;
      try {
        sessionStorage.setItem(storageKey, String(Math.round(el.scrollTop)));
      } catch {
        // Storage is optional.
      }
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.clearTimeout(settleTimer);
      observer?.disconnect();
      el.removeEventListener('scroll', onScroll);
    };
  }, [enabled, ref, storageKey]);
}
