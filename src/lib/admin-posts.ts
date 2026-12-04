import { cache } from "react";
import { createHash } from "node:crypto";
import matter from "./safe-matter";
import readingTime from "reading-time";
import { redirect } from "next/navigation";
import { getSession } from "./auth";
import { getAllPostsAdmin } from "./posts";
import { listDirectory, type GitHubEntry } from "./github-list";
import { readFile } from "./github";
import type { Post, PostMeta } from "./types";
import { isSafeSlug } from "./slug";
import fs from "node:fs";
import path from "node:path";

export function gitBlobSha(raw: string): string {
  return createHash("sha1").update(`blob ${Buffer.byteLength(raw)}\0`).update(raw).digest("hex");
}

export function parseAdminPost(slug: string, raw: string): Post & { published: boolean; publishAt?: string } {
  const { data, content } = matter(raw);
  const meta = data as PostMeta;
  return {
    ...meta, slug, content,
    date: data.date instanceof Date ? data.date.toISOString().split("T")[0] : String(data.date),
    readingTime: readingTime(content.replace(/<details>[\s\S]*?<\/details>/gi, "")).text,
    type: meta.type ?? "how-to",
    published: meta.published !== false,
  };
}

async function authorize() {
  if (!(await getSession())) redirect("/admin/login");
}

/** One directory read; unchanged blobs reuse the local snapshot, changed drafts load live. */
export const getAllPostsAdminLive = cache(async () => {
  await authorize();
  if (!process.env.GITHUB_TOKEN || !process.env.GITHUB_REPO) {
    if (process.env.NODE_ENV !== "production") return getAllPostsAdmin();
    throw new Error("Live content repository is not configured");
  }
  const entries = await listDirectory("content/posts");
  if (!entries) throw new Error("Could not load current posts from GitHub");
  return resolveAdminPosts(entries, (name) => {
    const local = path.join(process.cwd(), "content/posts", name);
    return fs.existsSync(local) ? fs.readFileSync(local, "utf8") : null;
  }, readFile);
});

export async function resolveAdminPosts(
  entries: GitHubEntry[],
  readSnapshot: (name: string) => string | null,
  readRemote: (path: string) => Promise<string | null>,
) {
  const files = entries.filter((entry) => entry.type === "file" && entry.name.endsWith(".mdx"));
  const posts: ReturnType<typeof parseAdminPost>[] = [];
  // Bound remote reads. Most entries match the deployment's blob and need no fetch.
  for (let start = 0; start < files.length; start += 6) {
    const batch = await Promise.all(files.slice(start, start + 6).map(async (entry) => {
      const slug = entry.name.slice(0, -4);
      if (!isSafeSlug(slug)) throw new Error("Invalid post filename");
      let raw: string | null = null;
      const snapshot = readSnapshot(entry.name);
      if (snapshot !== null && gitBlobSha(snapshot) === entry.sha) raw = snapshot;
      raw ??= await readRemote(entry.path);
      if (raw === null) throw new Error(`Could not read post: ${slug}`);
      return parseAdminPost(slug, raw);
    }));
    posts.push(...batch);
  }
  return posts.sort((a, b) => new Date(b.publishAt ?? b.date).getTime() - new Date(a.publishAt ?? a.date).getTime());
}

export const getPostBySlugAdminLive = cache(async (slug: string) => {
  await authorize();
  if (!isSafeSlug(slug)) return null;
  const raw = await readFile(`content/posts/${slug}.mdx`);
  return raw === null ? null : parseAdminPost(slug, raw);
});
