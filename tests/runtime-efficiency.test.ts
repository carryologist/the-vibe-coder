import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch, getRewrittenUrl } from "next/experimental/testing/server";
import { config, proxy } from "../src/proxy";
import { getPublicPostCards } from "../src/lib/public-post-index";

const matches = (url: string, headers: Record<string, string> = {}) =>
  unstable_doesMiddlewareMatch({ config, nextConfig: {}, url, headers });

test("normal readers, crawlers, raw resources and OG images bypass proxy", () => {
  for (const ua of ["Mozilla/5.0 Chrome/130", "Googlebot/2.1", "Twitterbot/1.0"]) {
    assert.equal(matches("/posts/example", { accept: "text/html", "user-agent": ua }), false);
  }
  for (const url of ["/", "/tags/agents", "/posts/example/raw", "/posts/example/opengraph-image"]) {
    assert.equal(matches(url, { accept: "text/markdown", "user-agent": "curl/8.0" }), false);
  }
});

test("Markdown and CLI candidates reach negotiation, including trailing slashes", () => {
  for (const url of ["/posts/example", "/posts/example/"]) {
    assert.equal(matches(url, { accept: "text/markdown" }), true);
    for (const ua of ["curl/8.0", "python-requests/2.0", "Go-http-client/1.1", "Wget/1.0", "HTTPie/3.0"]) {
      assert.equal(matches(url, { "user-agent": ua }), true, ua);
    }
  }
});

test("negotiation respects explicit HTML and Markdown preferences", async () => {
  for (const [accept, rewritten] of [
    ["text/markdown", true],
    ["text/html;q=0.5, text/markdown;q=1", true],
    ["text/html, text/markdown;q=0.5", false],
    ["text/markdown;q=0", false],
  ] as const) {
    const response = await proxy(new NextRequest("https://vibescoder.dev/posts/example", { headers: { accept } }));
    assert.equal(!!getRewrittenUrl(response), rewritten, accept);
    if (rewritten) assert.equal(new URL(getRewrittenUrl(response)!).pathname, "/posts/example/raw");
  }
});

test("CLI clients negotiate Markdown without the full browser user-agent parser", async () => {
  for (const ua of ["curl/8.0", "python-requests/2.0", "Python-urllib/3.0", "Go-http-client/1.1", "HTTPie/3.0"]) {
    const response = await proxy(new NextRequest("https://vibescoder.dev/posts/example", { headers: { "user-agent": ua, accept: "*/*" } }));
    assert.equal(new URL(getRewrittenUrl(response)!).pathname, "/posts/example/raw", ua);
  }
});

test("admin and API protection still match and reject unauthenticated requests", async () => {
  for (const url of ["/admin", "/admin/drafts", "/api/posts", "/api/settings"]) {
    assert.equal(matches(url), true);
    const response = await proxy(new NextRequest(`https://vibescoder.dev${url}`));
    if (url.startsWith("/api")) assert.equal(response.status, 401);
    else assert.equal(new URL(response.headers.get("location")!).pathname, "/admin/login");
  }
});

test("homepage index contains only public cards and matches published content", async () => {
  const { getAllPosts } = await import("../src/lib/posts");
  const { postCardData } = await import("../src/lib/post-card-data");
  const cards = await getPublicPostCards();
  assert.deepEqual(cards, JSON.parse(JSON.stringify(getAllPosts().map(postCardData))));
  for (const card of cards) {
    for (const field of ["content", "production", "publishAt", "published"]) assert.equal(field in card, false);
  }
});
