interface Props {
  hasMore: boolean;
  remaining: number;
  onMore: () => void;
  sentinelRef: (el: HTMLElement | null) => void;
}

/** End-of-list marker for useIncrementalList: loads more on scroll, with a button as fallback. */
export function ShowMoreRows({ hasMore, remaining, onMore, sentinelRef }: Props) {
  if (!hasMore) return null;
  return (
    <div ref={sentinelRef} className="flex justify-center py-3">
      <button type="button" onClick={onMore} className="btn btn-secondary text-xs">
        Show more ({remaining.toLocaleString()} not shown yet)
      </button>
    </div>
  );
}
