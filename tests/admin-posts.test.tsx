import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import test from "node:test";
import assert from "node:assert/strict";
import { gitBlobSha, parseAdminPost, requireCompleteAdminPosts, resolveAdminPostListing } from "../src/lib/admin-posts";
import { AdminPostIssues } from "../src/components/admin/AdminPostIssues";
import { DraftsList } from "../src/components/admin/DraftsList";

const mdx = (title: string, date = "2026-12-01") => `---\ntitle: ${title}\ndate: '${date}'\npublished: false\ndescription: Example\ntags: [agents]\n---\nDraft body\n`;
function entry(slug: string, raw: string) {
  return { name: `${slug}.mdx`, path: `content/posts/${slug}.mdx`, type: "file" as const, size: Buffer.byteLength(raw), sha: gitBlobSha(raw) };
}

test("an isolated malformed live draft does not break valid drafts, including later batches", async () => {
  const good = mdx("Good draft");
  const broken = good.replace("description: Example", "description: New mission: collect metrics");
  const newer = mdx("Newer draft", "2026-12-30");
  const entries = [entry("bad", broken), entry("snapshot-bad", broken), ...Array.from({ length: 5 }, (_, i) => entry(`good-${i}`, good)), entry("newer", newer)];
  const remoteReads: string[] = [];
  const result = await resolveAdminPostListing(entries, filename => filename === "bad.mdx" ? good : filename === "newer.mdx" ? null : filename === "snapshot-bad.mdx" ? broken : good, async path => {
    remoteReads.push(path);
    return path.endsWith("bad.mdx") ? broken : newer;
  });
  assert.equal(result.posts.length, 6);
  assert.equal(result.posts[0].slug, "newer");
  assert.ok(result.posts.every(p => !p.published));
  assert.deepEqual(result.issues.map(i => i.filename), ["bad.mdx", "snapshot-bad.mdx"]);
  assert.match(result.issues[0].reason, /Invalid data-only YAML/);
  assert.deepEqual(remoteReads.sort(), ["content/posts/bad.mdx", "content/posts/newer.mdx"]);
  assert.throws(() => requireCompleteAdminPosts(result), /Incomplete post inventory/);
});

test("valid YAML with invalid listing metadata is identified rather than passed to the UI", async () => {
  const good = mdx("Good");
  for (const bad of [
    good.replace("title: Good", "title: [broken]"),
    good.replace("description: Example", "description: {bad: value}"),
    good.replace("tags: [agents]", "tags: [42]"),
    good.replace("date: '2026-12-01'", "date: tomorrow"),
    good.replace("published: false", "published: 'false'"),
    good.replace("published: false", "published: false\npublishAt: invalid"),
    good.replace("published: false", "published: false\ndevtoUrl: []"),
  ]) {
    const listing = await resolveAdminPostListing([entry("bad", bad)], () => bad, async () => null);
    assert.equal(listing.posts.length, 0);
    assert.match(listing.issues[0].reason, /Invalid post metadata/);
  }
});

test("correcting frontmatter restores the post on the next listing without a redeploy", async () => {
  const raw = mdx("Title").replace("description: Example", "description: 'New mission: collect metrics'");
  const result = await resolveAdminPostListing([entry("fixed", raw)], () => null, async () => raw);
  assert.equal(result.issues.length, 0);
  assert.equal(requireCompleteAdminPosts(result)[0].description, "New mission: collect metrics");
  assert.equal(parseAdminPost("fixed", raw).published, false);
});

test("missing files, invalid paths and transport failures still fail closed", async () => {
  const raw = mdx("Title");
  await assert.rejects(resolveAdminPostListing([entry("missing", raw)], () => null, async () => null), /Could not read post/);
  await assert.rejects(resolveAdminPostListing([entry("../escape", raw)], () => raw, async () => raw), /Invalid post filename/);
  await assert.rejects(resolveAdminPostListing([entry("remote", raw)], () => null, async () => { throw new Error("network failure"); }), /network failure/);
});

test("warning is explicit, escapes filename and omits content; normal UI has no warning", () => {
  const issues = [{ filename: "bad-<script>.mdx", reason: "Invalid data-only YAML frontmatter" }];
  const html = renderToStaticMarkup(<AdminPostIssues issues={issues} />);
  assert.match(html, /role="alert"/);
  assert.match(html, /1 post skipped/);
  assert.match(html, /bad-&lt;script&gt;\.mdx/);
  assert.match(html, /Invalid data-only YAML/);
  assert.doesNotMatch(html, /<script>/);
  assert.equal(renderToStaticMarkup(<AdminPostIssues issues={[]} />), "");
  assert.match(renderToStaticMarkup(<DraftsList drafts={[]} hasSkippedPosts />), /No readable drafts/);
  assert.match(renderToStaticMarkup(<DraftsList drafts={[]} />), /All posts are published/);
});
