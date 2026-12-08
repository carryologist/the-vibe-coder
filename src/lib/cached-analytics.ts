import { unstable_cache } from "next/cache";
import { getPostViewCounts } from "./analytics";

// Cache only public counts. Auth, revocation, and rate limits stay uncached.
// The application does not enable Cache Components, so use the compatible API.
export const getCachedPostViewCounts = unstable_cache(
  getPostViewCounts,
  ["public-post-view-counts-v1"],
  { revalidate: 3600 },
);
