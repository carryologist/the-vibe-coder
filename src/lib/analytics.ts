import { unstable_rethrow } from "next/navigation";
import { Redis } from "@upstash/redis";

function getRedis() {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return new Redis({ url, token });
}

/**
 * Fetch all-time view counts for a list of post slugs.
 * Uses the `views:total:/posts/{slug}` running-total keys.
 * Returns a slug → count map.
 */
export async function getPostViewCounts(
  slugs: string[],
): Promise<Record<string, number>> {
  const redis = getRedis();
  if (!redis || slugs.length === 0) return {};

  try {
    // MGET is one billed command, unlike a pipeline of individual GETs.
    const results = await redis.mget<number[]>(
      ...slugs.map((slug) => `views:total:/posts/${slug}`),
    );
    return Object.fromEntries(slugs.map((slug, i) => [slug, results[i] || 0]));
  } catch (error) {
    unstable_rethrow(error);
    console.error("Post view counts unavailable:", error);
    // Analytics must not take down the public homepage.
    return {};
  }
}

/** Shared admin/MCP summary, using at most three billed read commands. */
export async function getAnalyticsSummary(
  redis: Redis,
  tz: string,
  now = new Date(),
) {
  let today: string;
  try {
    today = now.toLocaleDateString("en-CA", { timeZone: tz });
  } catch {
    today = now.toISOString().split("T")[0];
  }
  const end = new Date(today + "T12:00:00Z");
  const dates = Array.from({ length: 30 }, (_, i) => {
    const day = new Date(end);
    day.setUTCDate(day.getUTCDate() - (29 - i));
    return day.toISOString().split("T")[0];
  });
  const results = await redis.mget<number[]>(...dates.map((date) => `views:${date}:total`));
  const days = dates.map((date, i) => ({ date, views: results[i] || 0 }));
  const paths = await redis.smembers<string[]>("views:paths");
  const counts = paths.length
    ? await redis.mget<number[]>(...paths.map((path) => `views:${today}:${path}`))
    : [];
  const topPages = paths
    .map((path, i) => ({ path, views: counts[i] || 0 }))
    .filter((page) => page.views > 0)
    .sort((a, b) => b.views - a.views)
    .slice(0, 10);
  return { totalViews: days.reduce((sum, day) => sum + day.views, 0), days, topPages };
}
