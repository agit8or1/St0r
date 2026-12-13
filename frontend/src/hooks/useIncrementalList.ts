import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Renders a long list in steps: the first `step` rows, then the next `step` each time the end of the
 * list scrolls into view (or "Show more" is pressed). A directory with tens of thousands of entries
 * or a long log no longer creates every row at once; lists shorter than `step` render exactly as
 * before. The count starts over when `resetKey` changes (another folder, other filters), not when the
 * same list is refreshed.
 */
export function useIncrementalList<T>(items: T[], { step = 300, resetKey }: { step?: number; resetKey?: unknown } = {}) {
  const [count, setCount] = useState(step);
  const [lastKey, setLastKey] = useState(resetKey);
  if (lastKey !== resetKey) {
    // Adjusting state during render on a key change (React's documented pattern, no extra effect pass).
    setLastKey(resetKey);
    setCount(step);
  }
  const showMore = useCallback(() => setCount((c) => c + step), [step]);
  const hasMore = items.length > count;

  // Load the next step when the sentinel after the last row becomes visible.
  const observer = useRef<IntersectionObserver | null>(null);
  const sentinelRef = useCallback((el: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    observer.current = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) showMore();
    }, { rootMargin: '200px' });
    observer.current.observe(el);
  }, [showMore]);
  useEffect(() => () => observer.current?.disconnect(), []);

  return {
    visible: hasMore ? items.slice(0, count) : items,
    hasMore,
    remaining: Math.max(0, items.length - count),
    showMore,
    sentinelRef,
  };
}
