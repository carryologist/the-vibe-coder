import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PostListWithFilters } from "../src/components/PostListWithFilters";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { postCardData } from "../src/lib/post-card-data";
import { gitBlobSha, parseAdminPost, resolveAdminPosts } from "../src/lib/admin-posts";
import { optimizePng } from "../scripts/prepare-images";
import type { Post } from "../src/lib/types";

const mdx = (title: string) => `---\ntitle: ${title}\ndate: '2026-12-01'\npublished: false\npublishAt: '2026-12-01T12:00:00Z'\ndescription: Example\ntags: [agents]\nproduction:\n  work:\n    - harness: Codex\n---\nDraft body\n`;

test("public cards cannot ship article bodies or private editorial fields", () => {
  const post = { slug: "example", title: "Example", description: "Summary", tags: [], date: "2026-11-30", type: "how-to", readingTime: "2 min read", content: "BODY".repeat(100_000), production: { work: [{ harness: "editorial" }] }, publishAt: "private", unknownField: "private" } as Post;
  const data = JSON.stringify(postCardData(post));
  assert.ok(data.length < 250);
  for (const field of ["content", "production", "publishAt", "unknownField", "BODY"]) assert.ok(!data.includes(field));
});

test("live admin listings reuse identical blobs but load changed and newly created drafts", async () => {
  const old = mdx("Old title");
  const changed = mdx("Current title");
  const entries = ["unchanged", "changed", "new"].map((slug) => ({ name: `${slug}.mdx`, path: `content/posts/${slug}.mdx`, type: "file" as const, size: 1, sha: gitBlobSha(slug === "unchanged" ? old : changed) }));
  const reads: string[] = [];
  const posts = await resolveAdminPosts(entries, (name) => name === "new.mdx" ? null : old, async (file) => { reads.push(file); return changed; });
  assert.equal(posts.length, 3);
  assert.deepEqual(reads.sort(), ["content/posts/changed.mdx", "content/posts/new.mdx"]);
  assert.equal(posts.find((p) => p.slug === "changed")?.title, "Current title");
  assert.equal(posts[0].published, false);
  assert.equal(posts[0].publishAt, "2026-12-01T12:00:00Z");
  assert.deepEqual(posts[0].production?.work, [{ harness: "Codex" }]);
  assert.equal((await resolveAdminPosts([], () => old, async () => old)).length, 0, "deleted files must not survive through the snapshot");
});

test("missing current drafts fail clearly instead of returning stale content", async () => {
  await assert.rejects(resolveAdminPosts([{ name: "draft.mdx", path: "content/posts/draft.mdx", type: "file", size: 1, sha: "changed" }], () => mdx("stale"), async () => null), /Could not read post/);
  assert.equal(gitBlobSha("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
  assert.equal(parseAdminPost("draft", mdx("Title")).date, "2026-12-01");
});

test("PNG optimization reduces bytes while preserving dimensions, pixels, and the original URL", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "vibe-image-"));
  try {
    const file = path.join(dir, "original.png");
    const input = await sharp({ create: { width: 160, height: 120, channels: 4, background: { r: 20, g: 40, b: 80, alpha: 0.7 } } }).png({ compressionLevel: 0 }).toBuffer();
    await writeFile(file, input);
    const saved = await optimizePng(file);
    assert.ok(saved > 0);
    const output = await readFile(file);
    assert.equal(input.length - output.length, saved);
    assert.deepEqual(await sharp(output).raw().toBuffer(), await sharp(input).raw().toBuffer());
    const meta = await sharp(output).metadata();
    assert.equal(meta.width, 160); assert.equal(meta.height, 120);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test("the static homepage renders a bounded first page with crawlable links", () => {
  const posts = Array.from({ length: 50 }, (_, i) => ({ slug: `post-${i}`, title: `Post ${i}`, description: "Summary", tags: [], date: "2026-11-30", type: "how-to" as const, readingTime: "2 min read" }));
  const html = renderToStaticMarkup(React.createElement(PostListWithFilters, { posts, allTags: [] }));
  assert.equal((html.match(/<article /g) ?? []).length, 24);
  assert.ok(html.includes('href="/posts/post-0"'));
  assert.ok(html.includes("26 remaining"));
  assert.ok(!html.includes('href="/posts/post-24"'));
});
