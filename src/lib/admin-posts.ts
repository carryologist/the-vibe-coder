import { cache } from "react";
import { createHash } from "node:crypto";
import matter, { FrontmatterError } from "./safe-matter";
import readingTime from "reading-time";
import { redirect } from "next/navigation";
import { getSession } from "./auth";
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
  // Valid YAML can still contain values that break the listing components.
  const date = data.date instanceof Date && Number.isFinite(data.date.getTime())
    ? data.date.toISOString().split("T")[0] : data.date;
  if (typeof data.title !== "string" || !data.title.trim()) throw new FrontmatterError("Invalid post metadata: title must be a nonempty string");
  if (typeof data.description !== "string") throw new FrontmatterError("Invalid post metadata: description must be a string");
  if (!Array.isArray(data.tags) || !data.tags.every((tag: unknown) => typeof tag === "string")) throw new FrontmatterError("Invalid post metadata: tags must contain only strings");
  if (typeof date !== "string" || !Number.isFinite(Date.parse(date))) throw new FrontmatterError("Invalid post metadata: date must be a valid date");
  if (data.published !== undefined && typeof data.published !== "boolean") throw new FrontmatterError("Invalid post metadata: published must be a boolean");
  if (data.publishAt != null && (typeof data.publishAt !== "string" || !Number.isFinite(Date.parse(data.publishAt)))) throw new FrontmatterError("Invalid post metadata: publishAt must be a valid date");
  if (data.devtoUrl != null && typeof data.devtoUrl !== "string") throw new FrontmatterError("Invalid post metadata: devtoUrl must be a string");
  const meta = data as PostMeta;
  return {
    ...meta, slug, content,
    date,
    readingTime: readingTime(content.replace(/<details>[\s\S]*?<\/details>/gi, "")).text,
    type: meta.type ?? "how-to",
    published: meta.published !== false,
  };
}

async function authorize() {
  if (!(await getSession())) redirect("/admin/login");
}

export interface AdminPostIssue {
  filename: string;
  reason: string;
}

export interface AdminPostListing {
  posts: ReturnType<typeof parseAdminPost>[];
  issues: AdminPostIssue[];
}

// Expected content errors are reported to the authenticated UI, not swallowed.
// Keep directory/read/auth failures strict: an incomplete inventory caused by
// an outage is different from an explicitly identified malformed post.
export const getAdminPostListingLive = cache(async (): Promise<AdminPostListing> => {
  await authorize();
  const directory = path.join(process.cwd(), "content/posts");
  let result: AdminPostListing;
  if (!process.env.GITHUB_TOKEN || !process.env.GITHUB_REPO) {
    if (process.env.NODE_ENV === "production") throw new Error("Live content repository is not configured");
    if (!fs.existsSync(directory)) return { posts: [], issues: [] };
    const entries: GitHubEntry[] = fs.readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => ({ name: entry.name, path: path.join(directory, entry.name), type: "file", size: 0, sha: "" }));
    result = await resolveAdminPostListing(entries, () => null, async file => fs.readFileSync(file, "utf8"));
  } else {
    const entries = await listDirectory("content/posts");
    if (!entries) throw new Error("Could not load current posts from GitHub");
    result = await resolveAdminPostListing(entries, (name) => {
      const local = path.join(directory, name);
      return fs.existsSync(local) ? fs.readFileSync(local, "utf8") : null;
    }, readFile);
  }
  for (const issue of result.issues) {
    console.warn("Admin post skipped:", issue.filename, issue.reason);
  }
  return result;
});

export function requireCompleteAdminPosts(listing: AdminPostListing) {
  // A partial result MUST NOT be used for image orphan detection or any
  // consumer whose correctness depends on seeing every post.
  if (listing.issues.length) {
    throw new FrontmatterError(`Incomplete post inventory: ${listing.issues.length} malformed post(s)`);
  }
  return listing.posts;
}

export const getAllPostsAdminLive = cache(async () =>
  requireCompleteAdminPosts(await getAdminPostListingLive())
);

export async function resolveAdminPostListing(
  entries: GitHubEntry[],
  readSnapshot: (name: string) => string | null,
  readRemote: (path: string) => Promise<string | null>,
): Promise<AdminPostListing> {
  const files = entries.filter((entry) => entry.type === "file" && entry.name.endsWith(".mdx"));
  const posts: AdminPostListing["posts"] = [];
  const issues: AdminPostIssue[] = [];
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
      try {
        return { post: parseAdminPost(slug, raw) } as const;
      } catch (error) {
        if (!(error instanceof FrontmatterError)) throw error;
        return { issue: { filename: entry.name, reason: error.message } } as const;
      }
    }));
    for (const item of batch) {
      if (item.post) posts.push(item.post);
      else issues.push(item.issue);
    }
  }
  posts.sort((a, b) => new Date(b.publishAt ?? b.date).getTime() - new Date(a.publishAt ?? a.date).getTime());
  return { posts, issues };
}

/** Strict resolver retained for complete-inventory consumers. */
export async function resolveAdminPosts(
  entries: GitHubEntry[],
  readSnapshot: (name: string) => string | null,
  readRemote: (path: string) => Promise<string | null>,
) {
  return requireCompleteAdminPosts(await resolveAdminPostListing(entries, readSnapshot, readRemote));
}

export const getPostBySlugAdminLive = cache(async (slug: string) => {
  await authorize();
  if (!isSafeSlug(slug)) return null;
  const raw = await readFile(`content/posts/${slug}.mdx`);
  return raw === null ? null : parseAdminPost(slug, raw);
});
