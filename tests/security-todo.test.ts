import { config, pin } from "./authority-fixture";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { NextRequest } from "next/server";
import { PUT } from "../src/app/api/todo/route";
import { createSession } from "../src/lib/auth";
import { getUpNextSnapshot, reorderUpNext, TodoConflictError } from "../src/lib/todo";

const original = "## Up Next\r\n- [X]  same\r\n\r\n- [ ] same\r\n- [ ] third\r\n## Done\r\nunchanged";
test("reorder moves exact lines, including duplicate text, without touching other sections", () => {
  const moved = reorderUpNext(original, [1, 0, 2]);
  assert.equal(moved, original.replace("- [X]  same\r\n\r\n- [ ] same", "- [ ] same\r\n\r\n- [X]  same"));
  assert.equal(reorderUpNext(moved, [1, 0, 2]), original);
  for (const invalid of [[0, 1], [0, 0, 1], [0, 1, 3], [-1, 1, 2], [0, 0.5, 2]]) {
    assert.throws(() => reorderUpNext(original, invalid), TodoConflictError);
  }
  assert.throws(() => reorderUpNext("## Done", []), TodoConflictError);
});

test("reorder endpoint enforces the revision from the displayed snapshot", async t => {
  const previousPin = process.env.TODO_AUTHORITY_SHA256;
  const record = config("test/content");
  pin(record);
  const previousWriteMode = process.env.TODO_WRITE_MODE;
  t.after(() => {
    if (previousPin === undefined) delete process.env.TODO_AUTHORITY_SHA256;
    else process.env.TODO_AUTHORITY_SHA256 = previousPin;
    if (previousWriteMode === undefined) delete process.env.TODO_WRITE_MODE;
    else process.env.TODO_WRITE_MODE = previousWriteMode;
  });
  process.env.TODO_WRITE_MODE = "legacy";
  const prev = { ...process.env };
  const fetchBefore = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = fetchBefore;
    for (const key of ["SESSION_SECRET", "GITHUB_TOKEN", "GITHUB_REPO", "KV_REST_API_URL", "KV_REST_API_TOKEN"]) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  });
  Object.assign(process.env, { SESSION_SECRET: "test-session-only", GITHUB_TOKEN: "fixture", GITHUB_REPO: "test/content" });
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  let token = "";
  const headers = createRequire(import.meta.url)("next/headers");
  t.mock.method(headers, "cookies", async () => ({ get: () => token ? { value: token } : undefined }));
  const first = "a".repeat(40), second = "b".repeat(40), commit = "c".repeat(40);
  let content = original, sha = first, puts = 0, gets = 0, mode = "";
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/authority.json?ref=main")) return new Response(record);
    assert.equal(String(url), "https://api.github.com/repos/test/content/contents/content/TODO.md");
    if (init?.method === "PUT") {
      puts++;
      const body = JSON.parse(String(init.body));
      assert.equal(body.sha, sha);
      if (mode === "race") return new Response("", { status: 409 });
      content = Buffer.from(body.content, "base64").toString();
      sha = sha === first ? second : first;
      if (mode === "timeout") throw new Error("timeout after commit");
      if (mode === "drift") content += "someone else's change";
      return Response.json({ commit: { sha: commit } });
    }
    gets++;
    return Response.json({ sha, content: Buffer.from(content).toString("base64") });
  };
  const save = (body: object) => PUT(new NextRequest("https://example.test/api/todo", {
    method: "PUT", body: JSON.stringify(body),
  }));
  const a = { blobSha: first, order: [2, 1, 0] };
  assert.equal((await save(a)).status, 401);
  token = await createSession();
  assert.equal((await save({ order: a.order })).status, 400);
  assert.equal((await save({ order: ["same", "same", "third"] })).status, 400);
  assert.equal(gets, 0);
  const tabA = await getUpNextSnapshot(), tabB = await getUpNextSnapshot();
  assert.equal(tabA?.blobSha, first);
  assert.equal(tabA?.items.length, 3);
  assert.deepEqual(tabA, tabB);
  assert.equal((await save({ ...a, order: [0, 0, 2] })).status, 409);
  assert.equal((await (await save({ ...a, order: [0, 1, 2] })).json()).changed, false);
  assert.equal(puts, 0);
  const result = await (await save(a)).json();
  assert.deepEqual(result, { success: true, changed: true, commitSha: commit, blobSha: second });
  assert.equal((await save({ blobSha: tabB?.blobSha, order: [1, 2, 0] })).status, 409);
  assert.equal(puts, 1);
  assert.equal((await save({ ...a, blobSha: result.blobSha })).status, 200);
  assert.equal(content, original);
  for (const [scenario, status] of [["race", 409], ["timeout", 502], ["drift", 502]] as const) {
    mode = scenario;
    content = original;
    sha = first;
    const before: number = puts;
    assert.equal((await save(a)).status, status);
    assert.equal(puts, before + 1);
  }
});
