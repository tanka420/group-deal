import type { MouseEvent } from 'react';

/** Reference-counted viewport scroll and background-interaction lock for modals. */
let scrollLocks = 0;
let savedHtmlOverflow = '';
let savedBodyOverflow = '';
let savedHtmlOverscroll = '';
let savedBodyOverscroll = '';

let inertLocks = 0;
let savedRootInert = false;

export interface ModalLockOptions {
  /** Set `#root` inert (for non-`<dialog>.showModal()` portal overlays). */
  inertApp?: boolean;
}

export function acquireModalLock(options: ModalLockOptions = {}): () => void {
  const { inertApp = false } = options;
  let released = false;

  if (scrollLocks === 0) {
    savedHtmlOverflow = document.documentElement.style.overflow;
    savedBodyOverflow = document.body.style.overflow;
    savedHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    savedBodyOverscroll = document.body.style.overscrollBehavior;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    document.body.style.overscrollBehavior = 'none';
  }
  scrollLocks++;

  if (inertApp) {
    const app = document.getElementById('root');
    if (inertLocks === 0) {
      savedRootInert = Boolean(app?.inert);
      if (app) app.inert = true;
    }
    inertLocks++;
  }

  return () => {
    if (released) return;
    released = true;

    if (inertApp) {
      inertLocks = Math.max(0, inertLocks - 1);
      if (inertLocks === 0) {
        const app = document.getElementById('root');
        if (app) app.inert = savedRootInert;
      }
    }

    scrollLocks = Math.max(0, scrollLocks - 1);
    if (scrollLocks === 0) {
      document.documentElement.style.overflow = savedHtmlOverflow;
      document.body.style.overflow = savedBodyOverflow;
      document.documentElement.style.overscrollBehavior = savedHtmlOverscroll;
      document.body.style.overscrollBehavior = savedBodyOverscroll;
    }
  };
}

export function trapDialogTab(event: KeyboardEvent, container: HTMLElement | null, fallback?: HTMLElement | null): void {
  if (event.key !== 'Tab' || !container) return;
  const controls = Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary,[tabindex]:not([tabindex="-1"])'
    )
  ).filter(el => el.getClientRects().length > 0 && !el.closest('[hidden],[inert]'));
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (!first || !last) {
    event.preventDefault();
    fallback?.focus({ preventScroll: true });
    return;
  }
  const active = document.activeElement as HTMLElement | null;
  if (event.shiftKey && (active === first || !active || !controls.includes(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !active || !controls.includes(active))) {
    event.preventDefault();
    first.focus();
  }
}

export function isDialogBackdropClick(event: MouseEvent<HTMLDialogElement>): boolean {
  if (event.target !== event.currentTarget) return false;
  const rect = event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}
