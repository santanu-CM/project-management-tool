import { useEffect, type RefObject } from "react";

type DismissLayer = {
  id: number;
  root: RefObject<HTMLElement | null>;
  onClose: () => void;
};

let nextLayerId = 0;
const dismissStack: DismissLayer[] = [];

function topLayer(): DismissLayer | undefined {
  return dismissStack[dismissStack.length - 1];
}

/**
 * Closes on outside click and Escape.
 * Uses `click` (not `mousedown`) so unmounting an overlay cannot let the same
 * gesture's click land on a board/table card underneath (ghost open).
 *
 * Layers form a stack: only the topmost open dismissible handles Escape /
 * outside-click. That stops nested picker Cancel (which unmounts the click
 * target mid-event) from also closing a parent task modal, and stops Escape
 * from closing every open layer at once.
 *
 * The click listener is deferred one macrotask so an open-via-click control
 * cannot be closed by the same gesture. Clicks inside `[data-overlay-root]`
 * (portaled nested dialogs) are ignored so a parent panel does not dismiss.
 */
export function useDismiss(open: boolean, onClose: () => void, root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!open) {
      return;
    }

    const id = ++nextLayerId;
    const layer: DismissLayer = { id, root, onClose };
    dismissStack.push(layer);

    const onPointerClick = (event: MouseEvent) => {
      if (topLayer()?.id !== id) {
        return;
      }
      const target = event.target as Node | null;
      // Cancel buttons often unmount their own node before document bubble;
      // a detached target is not a true outside click on a lower layer.
      if (target instanceof Node && !target.isConnected) {
        return;
      }
      if (root.current?.contains(target)) {
        return;
      }
      if (target instanceof Element && target.closest("[data-overlay-root]")) {
        return;
      }
      onClose();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (topLayer()?.id !== id) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };

    // Defer past the opening click (and React's flush) before listening.
    const timer = window.setTimeout(() => {
      document.addEventListener("click", onPointerClick);
    }, 0);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("click", onPointerClick);
      document.removeEventListener("keydown", onKeyDown);
      const idx = dismissStack.findIndex((row) => row.id === id);
      if (idx >= 0) {
        dismissStack.splice(idx, 1);
      }
    };
  }, [open, onClose, root]);
}
