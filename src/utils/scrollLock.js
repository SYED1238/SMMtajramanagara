import { useEffect } from 'react';

export const STALE_SCROLL_LOCK_CLASSES = [
  'auth-modal-open',
  'my-orders-modal-open',
  'cart-drawer-open',
  'avatar-modal-open',
  'delete-account-modal-open',
  'gender-prompt-open',
  'food-modal-open',
  'corners-modal-open',
  'corner-page-open',
  'checkout-modal-open',
  'order-modal-open',
];

export const SCROLL_LOCK_QUERY =
  '[data-scroll-lock-overlay="open"], .corners-modal-backdrop.open, .modal-backdrop.open, [role="dialog"].open';

export function isOverlayElementOpen(el) {
  if (!el) return false;
  if (el.hidden === true) return false;
  if (el.style && el.style.display === 'none') return false;

  const overlayAttr =
    typeof el.getAttribute === 'function' ? el.getAttribute('data-scroll-lock-overlay') : el.dataset?.scrollLockOverlay;
  const isOpenState = overlayAttr === 'open' || Boolean(el.classList && el.classList.contains('open'));
  if (!isOpenState) return false;

  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const cs = window.getComputedStyle(el);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
    } catch {}
  }
  return true;
}

/**
 * Recomputes html/body scroll lock strictly from currently open DOM overlays.
 * Prevents stacked modal unmounts or interrupted Android back/tab switches from
 * leaving page scrolling permanently frozen.
 */
export function syncPageScrollLock(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return false;
  const body = doc.body;
  const root = doc.documentElement;
  let anyOverlayOpen = false;

  if (typeof doc.querySelectorAll === 'function') {
    try {
      const candidates = doc.querySelectorAll(SCROLL_LOCK_QUERY);
      for (const el of candidates) {
        if (isOverlayElementOpen(el)) {
          anyOverlayOpen = true;
          break;
        }
      }
    } catch {}
  }

  if (anyOverlayOpen) {
    if (body && body.style) body.style.overflow = 'hidden';
    if (root && root.style) root.style.overflow = 'hidden';
  } else {
    if (body && body.style) body.style.overflow = '';
    if (root && root.style) root.style.overflow = '';
    for (const cls of STALE_SCROLL_LOCK_CLASSES) {
      if (body && body.classList) body.classList.remove(cls);
      if (root && root.classList) root.classList.remove(cls);
    }
    for (const target of [body, root]) {
      if (target && target.classList) {
        for (const cls of Array.from(target.classList)) {
          if (cls === 'cart-drawer-open' || cls.endsWith('-modal-open')) {
            target.classList.remove(cls);
          }
        }
      }
    }
  }

  return anyOverlayOpen;
}

if (typeof window !== 'undefined') {
  // oxlint-disable-next-line no-underscore-dangle
  window.syncPageScrollLock = syncPageScrollLock;
}

/**
 * Synchronizes page scroll lock cleanly across modal open/close transitions.
 */
export function useModalScrollLock(isOpen) {
  useEffect(() => {
    syncPageScrollLock();
    return () => {
      syncPageScrollLock();
      if (typeof queueMicrotask === 'function') {
        queueMicrotask(() => syncPageScrollLock());
      }
    };
  }, [isOpen]);
}
