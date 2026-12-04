import { useEffect, useRef, useState } from "react";
import { useIsFetching, useIsMutating } from "@tanstack/react-query";

const MIN_VISIBLE_MS = 150;

/**
 * YouTube-style slim top bar for any in-flight TanStack Query activity.
 * Mount once under QueryClientProvider (app shell / main).
 */
export function MutationProgressBar() {
  const fetching = useIsFetching();
  const mutating = useIsMutating();
  const busy = fetching + mutating > 0;
  const [visible, setVisible] = useState(false);
  const shownAt = useRef<number | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (busy) {
      if (hideTimer.current) {
        clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }
      if (!visible) {
        shownAt.current = Date.now();
        setVisible(true);
      }
      return;
    }
    if (!visible) {
      return;
    }
    const elapsed = shownAt.current === null ? MIN_VISIBLE_MS : Date.now() - shownAt.current;
    const remaining = Math.max(0, MIN_VISIBLE_MS - elapsed);
    hideTimer.current = setTimeout(() => {
      setVisible(false);
      shownAt.current = null;
      hideTimer.current = null;
    }, remaining);
    return () => {
      if (hideTimer.current) {
        clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }
    };
  }, [busy, visible]);

  return (
    <div
      className={`pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5 overflow-hidden transition-opacity duration-150 ${
        visible ? "opacity-100" : "opacity-0"
      }`}
      aria-hidden={!visible}
      role="progressbar"
      aria-valuetext={visible ? "Loading" : undefined}
    >
      <div
        className={`h-full w-full origin-left bg-brand-500 ${visible ? "animate-[progress-indeterminate_1.1s_ease-in-out_infinite]" : ""}`}
      />
      <style>{`
        @keyframes progress-indeterminate {
          0% { transform: translateX(-100%) scaleX(0.35); }
          50% { transform: translateX(-10%) scaleX(0.55); }
          100% { transform: translateX(100%) scaleX(0.35); }
        }
      `}</style>
    </div>
  );
}
