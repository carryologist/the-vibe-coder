"use client";

import { useState, useCallback, useMemo, useSyncExternalStore } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { PostCard } from "@/components/PostCard";
import { FilterBar, type ActiveFilter } from "@/components/FilterBar";
import type { PostCardData } from "@/lib/post-card-data";

/* ── Types ─────────────────────────────────────────────────────────── */

interface PostListWithFiltersProps {
  posts: PostCardData[];
  allTags: string[];
}

// Subscribe to URL-only filter changes without opting the static list out of SSR.
function subscribeToFilters(notify: () => void) {
  window.addEventListener("popstate", notify);
  window.addEventListener("post-filters-change", notify);
  return () => {
    window.removeEventListener("popstate", notify);
    window.removeEventListener("post-filters-change", notify);
  };
}
const readFilterUrl = () => window.location.search;
const serverFilterUrl = () => "";

/* ── Component ─────────────────────────────────────────────────────── */

export function PostListWithFilters({
  posts,
  allTags,
}: PostListWithFiltersProps) {
  const search = useSyncExternalStore(subscribeToFilters, readFilterUrl, serverFilterUrl);
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);
  const activeFilter = (searchParams.get("filter") ?? "*") as ActiveFilter;
  const activeTag = searchParams.get("tag") ?? "*";
  const sortDir = searchParams.get("sort") === "oldest" ? "oldest" : "newest";
  const [visibleCount, setVisibleCount] = useState(24);

  /* Sync state → URL (shallow, no server re-fetch) */
  const syncUrl = useCallback(
    (filter: ActiveFilter, tag: string, sort: "newest" | "oldest") => {
      const params = new URLSearchParams();
      if (filter !== "*") params.set("filter", filter);
      if (tag !== "*") params.set("tag", tag);
      if (sort !== "newest") params.set("sort", sort);
      const qs = params.toString();
      window.history.replaceState(null, "", qs ? `?${qs}` : "/");
      window.dispatchEvent(new Event("post-filters-change"));
      setVisibleCount(24);
    },
    [],
  );

  const handleFilterChange = useCallback(
    (filter: ActiveFilter) => {
      syncUrl(filter, activeTag, sortDir);
    },
    [activeTag, sortDir, syncUrl],
  );

  const handleTagChange = useCallback(
    (tag: string) => {
      syncUrl(activeFilter, tag, sortDir);
    },
    [activeFilter, sortDir, syncUrl],
  );

  const handleSortChange = useCallback(
    (dir: "newest" | "oldest") => {
      syncUrl(activeFilter, activeTag, dir);
    },
    [activeFilter, activeTag, syncUrl],
  );

  /* Filter + sort */
  const filtered = useMemo(() => {
    let subset = posts;

    // Content-type filter
    if (activeFilter === "how-to" || activeFilter === "opinion") {
      subset = subset.filter((p) => p.type === activeFilter);
    }

    // Tag filter (from expanded tag row)
    if (activeTag !== "*") {
      subset = subset.filter((p) => p.tags.includes(activeTag));
    }

    // Sort
    if (activeFilter === "popular") {
      const COMMENT_WEIGHT = 20;
      const scored = subset.map((p) => ({
        post: p,
        score: (p.viewCount ?? 0) + (p.commentCount ?? 0) * COMMENT_WEIGHT,
      }));
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, 5).map((s) => s.post);
    }
    return sortDir === "newest" ? subset : [...subset].reverse();
  }, [posts, activeFilter, activeTag, sortDir]);

  /* Reset handler */
  const handleReset = useCallback(() => {
    syncUrl("*", "*", "newest");
  }, [syncUrl]);

  return (
    <>
      <FilterBar
        allTags={allTags}
        activeFilter={activeFilter}
        activeTag={activeTag}
        sortDir={sortDir}
        onFilterChange={handleFilterChange}
        onTagChange={handleTagChange}
        onSortChange={handleSortChange}
      />

      {filtered.length === 0 ? (
        <p
          className="text-sm text-on-surface-variant"
          style={{ fontFamily: "var(--font-label)" }}
        >
          No posts match.{" "}
          <button
            onClick={handleReset}
            className="text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary cursor-pointer"
          >
            Try [*] to reset.
          </button>
        </p>
      ) : (
        <div className="flex flex-col gap-6">
          <AnimatePresence mode="popLayout" initial={false}>
            {filtered.slice(0, visibleCount).map((post, i) => (
              <motion.div
                key={post.slug}
                layout
                initial={{ opacity: 0, y: 20 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  transition: {
                    duration: 0.35,
                    delay: i * 0.03,
                    ease: [0.21, 0.47, 0.32, 0.98],
                  },
                }}
                exit={{
                  opacity: 0,
                  y: -10,
                  transition: { duration: 0.2 },
                }}
              >
                <PostCard post={post} />
              </motion.div>
            ))}
          </AnimatePresence>
          {visibleCount < filtered.length && (
            <button type="button" onClick={() => setVisibleCount((count) => count + 24)}
              className="rounded-lg border border-outline-variant px-4 py-3 text-sm text-primary">
              Show more posts ({filtered.length - visibleCount} remaining)
            </button>
          )}
        </div>
      )}
    </>
  );
}
