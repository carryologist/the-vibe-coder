import fs from "node:fs";
import path from "node:path";
import { cache } from "react";
import type { PostCardData } from "./post-card-data";
import { postCardData } from "./post-card-data";

export const getPublicPostCards = cache(async (): Promise<PostCardData[]> => {
  const file = path.join(process.cwd(), "content", "post-index.json");
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  // next dev does not run prebuild. Production must include the build artifact.
  if (process.env.NODE_ENV !== "production") {
    const { getAllPosts } = await import("./posts");
    return getAllPosts().map(postCardData);
  }
  throw new Error("Missing public post index; run the prebuild scripts");
});
