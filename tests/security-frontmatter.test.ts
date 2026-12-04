import assert from "node:assert/strict";
import test from "node:test";
import matter from "../src/lib/safe-matter";
import { recordGeneration } from "../src/lib/production-generation";

test("JavaScript frontmatter is rejected before execution in generation attribution", () => {
  const global = globalThis as typeof globalThis & { __frontmatterSentinel?: string };
  const malicious = '---javascript\n({title: (globalThis.__frontmatterSentinel = "executed")})\n---\nBody';
  delete global.__frontmatterSentinel;
  assert.throws(() => matter(malicious), /plain YAML/);
  assert.throws(() => recordGeneration(malicious, undefined, "model"), /plain YAML/);
  assert.throws(() => recordGeneration("---\ntitle: Safe\n---\nBody", malicious, "model"), /plain YAML/);
  assert.equal(global.__frontmatterSentinel, undefined);
});

test("only bounded data-only YAML mappings are accepted", () => {
  for (const header of ["---js", "---json", "---yaml", "--- YAML", "---javascript "]) {
    assert.throws(() => matter(`${header}\n{}\n---\nBody`));
  }
  for (const yaml of ["!!js/function function() {}", "x: !unknown value", "title: First\ntitle: Second", "- array", "scalar"]) {
    assert.throws(() => matter(`---\n${yaml}\n---\nBody`));
  }
  assert.throws(() => matter("---\ntitle: Missing close"), /Unclosed/);
  assert.throws(() => matter(`---\nx: ${"a".repeat(256 * 1024)}\n---\nBody`), /too large/);
  const aliases = "x: &x [a, b]\ny: [" + Array(100).fill("*x").join(", ") + "]";
  assert.throws(() => matter(`---\n${aliases}\n---\nBody`));
});

test("normal editorial YAML and body round-trip without date or provenance loss", () => {
  const input = "---\r\ntitle: 'A title: with punctuation'\r\ndate: 2026-12-03\r\npublished: false\r\nproduction:\r\n  editorial:\r\n    - role: draft\r\n      harness: Codex\r\n---\r\n# Heading\n\nBody with {literal braces}.\n";
  const parsed = matter(input);
  assert.equal(parsed.data.date, "2026-12-03");
  assert.equal(parsed.data.published, false);
  assert.equal(parsed.content, "# Heading\n\nBody with {literal braces}.\n");
  const output = matter.stringify(parsed.content, parsed.data);
  assert.deepEqual(matter(output), parsed);
  assert.match(output, /date: '2026-12-03'/);
  assert.deepEqual(matter("Plain Markdown\n"), { data: {}, content: "Plain Markdown\n" });
});
