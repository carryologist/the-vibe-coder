import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import matter from "../src/lib/safe-matter";
import { appendProductionMarkdown, productionRows, productionSchema } from "../src/lib/production";
import { recordGeneration } from "../src/lib/production-generation";
import { PostProduction } from "../src/components/PostProduction";
import { setFrontmatterField } from "../src/lib/frontmatter";

const production = {
  work: [{ harness: "Hermes", models: ["Qwen"], equipment: ["2 × DGX Spark"], runtime: "vLLM" }],
  editorial: [{ role: "publish" as const, harness: "Codex via MCP" }],
};
const mdx = (extra = {}) => matter.stringify("## By the Numbers\n\n- 2 machines\n", { title: "Example", published: false, ...extra });

test("legacy, empty, and malformed metadata produce no footer or export changes", () => {
  for (const value of [undefined, null, {}, { work: [] }, { work: "bad" }, { editorial: [{ role: "invented" }] }, { work: [{ harness: " " }] }]) {
    assert.deepEqual(productionRows(value), []);
    assert.equal(appendProductionMarkdown("original\n", value), "original\n");
    assert.equal(renderToStaticMarkup(<PostProduction production={value} />), "");
  }
});

test("footer includes work equipment and model-free publishing", () => {
  const html = renderToStaticMarkup(<PostProduction production={production} />);
  for (const text of ["Behind this post", "Hermes", "Qwen", "DGX Spark", "vLLM", "Publishing", "Codex via MCP"]) assert.ok(html.includes(text));
  const exported = appendProductionMarkdown("## By the Numbers\n", production);
  assert.ok(exported.indexOf("Behind this post") > exported.indexOf("By the Numbers"));
});

test("exports escape executable MDX and HTML while page rendering escapes HTML", () => {
  const malicious = { work: [{ harness: '<script>{alert(1)}</script>\n# injected' }] };
  const exported = appendProductionMarkdown("body", malicious);
  assert.ok(!exported.includes("<script>"));
  assert.ok(!exported.includes("{alert"));
  assert.ok(!exported.includes("\n# injected"));
  assert.ok(renderToStaticMarkup(<PostProduction production={malicious} />).includes("&lt;script&gt;"));
});

test("new generation records actual runtime model, ignoring generated claims", () => {
  const result = matter(recordGeneration(mdx({ production }), undefined, "actual-model"));
  assert.deepEqual(result.data.production, { editorial: [{ role: "draft", harness: "Vibes Coder admin", models: ["actual-model"] }] });
});

test("regeneration preserves work and editorial attribution and deduplicates editing", () => {
  const original = mdx({ production });
  const once = recordGeneration(mdx(), original, "actual-model");
  const twice = matter(recordGeneration(mdx(), once, "actual-model"));
  assert.deepEqual(twice.data.production.work, production.work);
  assert.equal(twice.data.production.editorial.length, 2);
  assert.equal(twice.data.production.editorial[1].role, "edit");
  assert.equal(twice.data.production.editorial[1].models[0], "actual-model");
});

test("legacy regeneration does not opt in; invalid original provenance fails safely", () => {
  assert.equal(matter(recordGeneration(mdx({ production }), mdx(), "actual")).data.production, undefined);
  assert.throws(() => recordGeneration(mdx(), mdx({ production: { work: "bad" } }), "actual"));
});

test("publish and schedule frontmatter edits preserve nested attribution", () => {
  let source = mdx({ production });
  source = setFrontmatterField(source, "published", "true");
  source = setFrontmatterField(source, "publishAt", "'2026-12-01T12:00:00Z'");
  source = setFrontmatterField(source, "publishAt", null);
  assert.deepEqual(matter(source).data.production, production);
  assert.ok(productionSchema.safeParse(matter(source).data.production).success);
  assert.ok(!productionSchema.safeParse({ editorial: [{ role: "unknown", harness: "x" }] }).success);
});
