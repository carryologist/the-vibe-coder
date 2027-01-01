import { config, pin } from "./authority-fixture";
import assert from "node:assert/strict";
import test from "node:test";
import { MAX_MCP_BYTES, MAX_MCP_ELEMENTS, validateMcpRequest } from "../src/lib/mcp-input";
import { POST } from "../src/app/api/mcp/[transport]/route";

function request(body: unknown, authenticated = true) {
  return new Request("https://vibescoder.test/api/mcp/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-03-26",
      ...(authenticated ? { authorization: "Bearer test-mcp-token-at-least-16" } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function payload(response: Response) {
  const text = await response.text();
  const event = text.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(event ? event.slice(6) : text);
}

test("MCP rejects excessive bytes, collections, nesting and batches before schema validation", async () => {
  const large = request({ method: "tools/call", value: "x".repeat(MAX_MCP_BYTES) });
  assert.equal((await validateMcpRequest(large))?.status, 413);
  assert.equal((await validateMcpRequest(request({ value: Array(MAX_MCP_ELEMENTS + 1).fill(null) })))?.status, 413);
  let nested: unknown = {};
  for (let i = 0; i < 70; i++) nested = { nested };
  assert.equal((await validateMcpRequest(request(nested)))?.status, 413);
  assert.equal((await validateMcpRequest(request([{ method: "ping" }])))?.status, 400);
  const normal = request({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal(await validateMcpRequest(normal), null);
  assert.equal((await normal.json()).method, "tools/list", "SDK can still read the original body");
});

test("patched MCP handler keeps legacy clients, auth, all tools, and read-only calls working", async () => {
  const keys = ["MCP_API_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN", "GITHUB_TOKEN", "GITHUB_REPO"] as const;
  const old = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const oldFetch = globalThis.fetch;
  try {
    process.env.MCP_API_TOKEN = "test-mcp-token-at-least-16";
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    process.env.GITHUB_TOKEN = "test-only";
    process.env.GITHUB_REPO = "test-only/content";
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), "https://api.github.com/repos/test-only/content/contents/content/settings.json");
      assert.ok(!init?.method || init.method === "GET", "test must never make a write");
      return Response.json({ content: Buffer.from('{"stylePrompt":"Fixture"}').toString("base64"), sha: "fixture" });
    };
    assert.equal((await POST(request({ jsonrpc: "2.0", id: 1, method: "tools/list" }, false))).status, 401);
    const init = await POST(request({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
      protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "regression-test", version: "1" },
    } }));
    assert.equal(init.status, 200);
    assert.equal((await payload(init)).result.serverInfo.name, "vibescoder");
    const listed = await POST(request({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
    assert.equal(listed.status, 200);
    const tools = (await payload(listed)).result.tools;
    assert.equal(tools.length, 16);
    assert.ok(tools.some((tool: { name: string }) => tool.name === "get_settings"));
    const settings = await POST(request({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_settings", arguments: {} } }));
    assert.equal(settings.status, 200);
    const result = (await payload(settings)).result;
    assert.equal(result.isError, undefined);
    assert.equal(JSON.parse(result.content[0].text).stylePrompt, "Fixture");
    assert.equal((await POST(request({ value: Array(MAX_MCP_ELEMENTS + 1).fill(null) }))).status, 413);
  } finally {
    globalThis.fetch = oldFetch;
    for (const key of keys) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  }
});

test("TODO tools bind previews and edits to the reader's snapshot", async (t) => {
  const previousPin = process.env.TODO_AUTHORITY_SHA256;
  const record = config("test-only/content");
  pin(record);
  const previousWriteMode = process.env.TODO_WRITE_MODE;
  t.after(() => {
    if (previousPin === undefined) delete process.env.TODO_AUTHORITY_SHA256;
    else process.env.TODO_AUTHORITY_SHA256 = previousPin;
    if (previousWriteMode === undefined) delete process.env.TODO_WRITE_MODE;
    else process.env.TODO_WRITE_MODE = previousWriteMode;
  });
  process.env.TODO_WRITE_MODE = "legacy";
  const old = { ...process.env };
  const originalFetch = globalThis.fetch;
  const a = "a".repeat(40), b = "b".repeat(40), commit = "c".repeat(40);
  const baseline = [
    "## Up Next", "- [x] done", ...Array.from({ length: 6 }, (_, i) => `- [ ] item ${i}`),
    "## Active Editorial Sources", "- [ ] verify", "## Ideas / Backlog", "### Later", "- [ ] " + "📝".repeat(180), "## Done", "- [ ] ignored",
  ].join("\r\n");
  let raw = baseline, blob = a, puts = 0, reads = 0;
  let mode = "normal";
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const k of ["MCP_API_TOKEN", "GITHUB_TOKEN", "GITHUB_REPO", "KV_REST_API_URL", "KV_REST_API_TOKEN"]) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  });
  process.env.MCP_API_TOKEN = "test-mcp-token-at-least-16";
  process.env.GITHUB_TOKEN = "fixture";
  process.env.GITHUB_REPO = "test-only/content";
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/authority.json?ref=main")) return new Response(record);
    assert.equal(String(url), "https://api.github.com/repos/test-only/content/contents/content/TODO.md");
    if (init?.method === "PUT") {
      puts++;
      const body = JSON.parse(String(init.body));
      assert.equal(body.sha, a);
      assert.equal(body.branch, "main");
      if (mode === "race") return new Response("changed", { status: 409 });
      raw = Buffer.from(body.content, "base64").toString();
      blob = b;
      if (mode === "timeout") throw new Error("fixture timeout after commit");
      if (mode === "drift") raw += "another edit";
      return Response.json({ commit: { sha: commit } });
    }
    reads++;
    if (mode === "missing" || (mode === "offline" && blob === b)) return new Response("", { status: 503 });
    return Response.json({ content: Buffer.from(raw).toString("base64"), sha: blob });
  };
  async function call(name: string, args: object) {
    const result = await payload(await POST(request({
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
    })));
    assert.ok(result.result, JSON.stringify(result.error));
    return result.result;
  }
  async function read(args: object = {}) {
    const result = await call("get_todo", args);
    const data = JSON.parse(result.content[0].text);
    assert.equal(!!result.isError, !!data.error);
    return data;
  }
  const edit = { content: baseline + "\nnew", blobSha: a };
  async function write() {
    const result = await call("update_todo", edit);
    const data = JSON.parse(result.content[0].text);
    assert.equal(!!result.isError, !!data.error);
    return data;
  }

  await t.test("legacy reads, bounded previews, section boundaries and stale cursors", async () => {
    assert.deepEqual(await read(), { content: baseline, blobSha: a });
    const first = await read({ section: "Up Next" });
    assert.equal(first.items.length, 5);
    assert.equal(first.total, 6);
    assert.equal(first.content, undefined);
    const last = await read({ cursor: first.nextCursor });
    assert.deepEqual(last.items, [{ line: 8, preview: "item 5", truncated: false }]);
    assert.equal(last.nextCursor, null);
    const editorial = await read({ section: "Active Editorial Sources" });
    assert.equal(editorial.total, 1);
    assert.equal(editorial.items[0].preview, "verify");
    const backlog = await read({ section: "Ideas / Backlog" });
    assert.equal(backlog.total, 1);
    assert.equal(backlog.items[0].preview, "📝".repeat(160));
    assert.equal(backlog.items[0].truncated, true);
    assert.equal((await read({ cursor: "wrong" })).error, "invalid_cursor");
    blob = b;
    assert.equal((await read({ cursor: first.nextCursor })).error, "conflict");
    assert.equal((await write()).error, "conflict");
    blob = a;
    assert.equal(puts, 0);
  });

  await t.test("missing or malformed revisions, no-ops and unavailable reads never write", async () => {
    for (const args of [{ content: raw }, { content: raw, blobSha: "bad" }, { ...edit, content: " " }]) {
      assert.equal((await call("update_todo", args)).isError, true);
    }
    const noop = await call("update_todo", { content: raw, blobSha: a });
    assert.deepEqual(JSON.parse(noop.content[0].text), { success: true, changed: false, blobSha: a, sha: null });
    mode = "missing";
    assert.equal((await write()).error, "todo_unavailable");
    assert.equal((await read()).error, "todo_unavailable");
    assert.equal(puts, 0);
  });

  await t.test("one conditional PUT, distinct SHAs, no replay on conflict or uncertain outcome", async () => {
    for (const [scenario, expected] of Object.entries({
      race: "conflict", timeout: "write_unconfirmed", drift: "readback_mismatch", offline: "readback_unavailable", normal: "",
    })) {
      mode = scenario;
      raw = baseline;
      blob = a;
      const before = puts;
      reads = 0;
      const result = await write();
      assert.equal(puts, before + 1);
      assert.equal(reads, ["race", "timeout"].includes(mode) ? 1 : 2);
      if (expected) {
        assert.equal(result.error, expected);
        assert.equal(result.success, undefined);
        if (mode === "drift" || mode === "offline") assert.equal(result.sha, commit);
      } else {
        assert.deepEqual(result, { success: true, changed: true, sha: commit, blobSha: b });
        assert.equal(raw, edit.content);
        assert.equal((await write()).error, "conflict");
        assert.equal(puts, before + 1);
      }
    }
  });
});
