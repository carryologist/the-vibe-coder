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
