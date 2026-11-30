import assert from "node:assert/strict";
import test from "node:test";
import { Redis } from "@upstash/redis";
import { NextRequest } from "next/server";
import { loginErrorMessage } from "../src/lib/login-error";
import { getAnalyticsSummary, getPostViewCounts } from "../src/lib/analytics";
import { POST as track } from "../src/app/api/analytics/track/route";
import { rateLimit } from "../src/lib/rate-limit";

// Exercise the real Redis SDK with a fake transport, never a live database.
async function withRedis(
  run: (commands: unknown[][]) => Promise<void>,
  reply: (command: unknown[]) => unknown = () => null,
) {
  const oldFetch = globalThis.fetch;
  const oldUrl = process.env.KV_REST_API_URL;
  const oldToken = process.env.KV_REST_API_TOKEN;
  const commands: unknown[][] = [];
  process.env.KV_REST_API_URL = "https://redis.example.test";
  process.env.KV_REST_API_TOKEN = "test-only";
  globalThis.fetch = async (_input, init) => {
    const payload = JSON.parse(String(init?.body)) as unknown[];
    const respond = (command: unknown[]) => {
      commands.push(command);
      try { return { result: reply(command) }; }
      catch { return { error: "ERR max requests limit exceeded" }; }
    };
    return Response.json(Array.isArray(payload[0])
      ? (payload as unknown[][]).map(respond)
      : respond(payload));
  };
  try { await run(commands); }
  finally {
    globalThis.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.KV_REST_API_URL;
    else process.env.KV_REST_API_URL = oldUrl;
    if (oldToken === undefined) delete process.env.KV_REST_API_TOKEN;
    else process.env.KV_REST_API_TOKEN = oldToken;
  }
}

test("only bad credentials are called an invalid password", () => {
  assert.equal(loginErrorMessage(401), "Invalid password");
  for (const status of [403, 429, 500, 502, 503]) {
    assert.doesNotMatch(loginErrorMessage(status), /invalid password/i);
  }
  assert.match(loginErrorMessage(503), /temporarily unavailable/i);
  assert.equal(loginErrorMessage(503, { error: "Login is temporarily unavailable." }), "Login is temporarily unavailable.");
  assert.equal(loginErrorMessage(429, { error: "Wait 12 minutes." }), "Wait 12 minutes.");
  assert.doesNotThrow(() => loginErrorMessage(500, { error: { unsafe: true } }));
});

test("post counts use one billed read, preserve missing counts, and skip empty input", async () => {
  await withRedis(async (commands) => {
    assert.deepEqual(await getPostViewCounts([]), {});
    assert.equal(commands.length, 0);
    assert.deepEqual(await getPostViewCounts(["first", "second", "third"]), { first: 7, second: 0, third: 12 });
    assert.deepEqual(commands, [["mget", "views:total:/posts/first", "views:total:/posts/second", "views:total:/posts/third"]]);
  }, () => [7, null, 12]);
});

test("summary keeps local dates and top ten while spending only three commands", async () => {
  await withRedis(async (commands) => {
    const redis = new Redis({ url: process.env.KV_REST_API_URL!, token: "test-only" });
    const result = await getAnalyticsSummary(redis, "America/Los_Angeles", new Date("2026-12-01T01:00:00Z"));
    assert.equal(result.days.length, 30);
    assert.equal(result.days[0].date, "2026-11-01");
    assert.equal(result.days[29].date, "2026-11-30");
    assert.equal(result.totalViews, 30);
    assert.equal(result.topPages.length, 10);
    assert.deepEqual(result.topPages[0], { path: "/posts/11", views: 11 });
    assert.deepEqual(commands.map((c) => c[0]), ["mget", "smembers", "mget"]);
  }, (command) => command[0] === "smembers"
    ? Array.from({ length: 12 }, (_, i) => `/posts/${i}`)
    : String(command[1]).endsWith(":total") ? Array(30).fill(1) : Array.from({ length: 12 }, (_, i) => i));
});

test("empty summaries use two commands and invalid timezones fall back to UTC", async () => {
  await withRedis(async (commands) => {
    const redis = new Redis({ url: process.env.KV_REST_API_URL!, token: "test-only" });
    const result = await getAnalyticsSummary(redis, "invalid-timezone", new Date("2026-12-01T01:00:00Z"));
    assert.equal(result.days[29].date, "2026-12-01");
    assert.deepEqual(result.topPages, []);
    assert.equal(result.totalViews, 0);
    assert.equal(commands.length, 2);
  }, (command) => command[0] === "smembers" ? [] : Array(30).fill(null));
});

const request = (path: unknown, origin = "https://blog.test") => new NextRequest("https://blog.test/api/analytics/track", {
  method: "POST", headers: { host: "blog.test", origin, "content-type": "application/json" }, body: JSON.stringify({ path }),
});

test("invalid paths and cross-origin analytics consume no Redis commands", async () => {
  await withRedis(async (commands) => {
    for (const req of [request("/invalid"), request(null), request("/", "https://foreign.test")]) {
      assert.equal((await track(req)).status, 200);
    }
    assert.deepEqual(commands, []);
  });
});

test("quota errors keep public counts optional, stop tracking, and keep login limiting closed", async () => {
  const oldError = console.error;
  console.error = () => {};
  try {
    await withRedis(async (commands) => {
      assert.deepEqual(await getPostViewCounts(["first"]), {});
      commands.length = 0;
      assert.equal((await track(request("/"))).status, 200);
      assert.equal(commands.length, 1, "degraded limiter must not attempt analytics writes");
      const loginLimit = await rateLimit("login:test", 5, 900, { failClosed: true });
      assert.equal(loginLimit.ok, false);
      assert.equal(loginLimit.degraded, true);
    }, () => { throw new Error("quota exhausted"); });
  } finally { console.error = oldError; }
});


test("valid analytics retain all counters, expiry, and trailing-slash normalization", async () => {
  await withRedis(async (commands) => {
    assert.equal((await track(request("/posts/example/"))).status, 200);
    const writes = commands.filter((command) => String(command[1]).startsWith("views:"));
    assert.equal(writes.length, 6);
    assert.ok(writes.some((command) => command[0] === "incr" && command[1] === "views:total:/posts/example"));
    assert.equal(writes.filter((command) => command[0] === "expire").length, 2);
    assert.ok(writes.some((command) => command[0] === "sadd" && command[1] === "views:paths" && command[2] === "/posts/example"));
  }, (command) => command[0] === "set" ? "OK" : 1);
});
