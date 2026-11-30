import type { Post } from "./types";

/** Public list payload: never serialize article bodies or editorial metadata. */
export type PostCardData = Pick<Post, "slug" | "title" | "date" | "description" | "tags" | "type" | "readingTime" | "commentCount" | "viewCount">;

export function postCardData(post: Post): PostCardData {
  const { slug, title, date, description, tags, type, readingTime, commentCount, viewCount } = post;
  return { slug, title, date, description, tags, type, readingTime, commentCount, viewCount };
}
