import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { createSession } from "../src/lib/auth";
import { PUT } from "../src/app/api/todo/route";
import { POST as launch } from "../src/app/api/todo/launch-agent/route";
import { POST as slack } from "../src/app/api/slack/todo/route";
import { getTodo, updateTodo } from "../src/lib/mcp-todo";
import { commitFile, commitFileRaw, deleteFile, updateFile } from "../src/lib/github";
import { checkTodoWrite } from "../src/lib/todo-freeze";
import { config, pin } from "./authority-fixture";
import { todoFrozen } from "../src/lib/todo-freeze";
import { PUT as edit } from "../src/app/api/posts/route";
import { POST as syndicate } from "../src/app/api/syndicate/devto/route";

test("frozen TODO rejects stale writers before outbound calls and permits reads", async t => {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  delete process.env.TODO_WRITE_MODE;
  Object.assign(process.env, { SESSION_SECRET: "fixture-only", SLACK_SIGNING_SECRET: "fixture",
    CODER_AGENT_LAUNCH_ENABLED: "true", GITHUB_TOKEN: "fixture", GITHUB_REPO: "test/content" });
  const sha = "a".repeat(40);
  const path = "content/TODO.md";
  const fetchMock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ sha, content: Buffer.from("## Up Next\n- [ ] old").toString("base64") }));
  const token = await createSession();
  t.mock.method(createRequire(import.meta.url)("next/headers"), "cookies",
    async () => ({ get: () => ({ value: token }) }));
  const req = new NextRequest("https://example.test/api/todo", {
    method: "PUT", body: JSON.stringify({ blobSha: sha, order: [0] }) });
  assert.equal((await PUT(req)).status, 410);
  assert.equal((await launch()).status, 410);
  const stamp = String(Math.floor(Date.now()/1000));
  const body = "text=old";
  const sig = createHmac("sha256", "fixture").update("v0:"+stamp+":"+body).digest("hex");
  assert.equal((await slack(new NextRequest("https://example.test/api/slack/todo",
    { method: "POST", body, headers: { "x-slack-request-timestamp": stamp,
      "x-slack-signature": "v0="+sig } }))).status, 410);
  assert.equal((await updateTodo({content:"changed", blobSha:sha})).isError, true);
  for (const op of [commitFile(path,"new","test"), commitFileRaw(path,"bmV3","test"),
    updateFile(path,"test",()=>"new"), deleteFile(path,"test")]) {
    await assert.rejects(op, /read-only/);
  }
  process.env.TODO_WRITE_MODE = "invalid";
  await assert.rejects(checkTodoWrite(path));
  await checkTodoWrite("content/posts/example.mdx");
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(JSON.parse((await getTodo({})).content[0].text).readOnly, true);
  assert.equal(fetchMock.mock.callCount(), 1);
});


test("only an exact current, pinned TODO decision permits legacy writes", async t => {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  const repo = "test/content";
  Object.assign(process.env, { GITHUB_REPO:repo, GITHUB_TOKEN:"fixture", TODO_WRITE_MODE:"legacy" });
  let record = config(repo);
  let status = 200;
  const mock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.cache, "no-store");
    assert.ok(String(url).endsWith("/authority.json?ref=main"));
    if (!status) throw Error("offline");
    return new Response(record, { status });
  });
  delete process.env.TODO_AUTHORITY_SHA256;
  assert.equal(await todoFrozen(), true);
  pin(record);
  assert.equal(await todoFrozen(), false);
  for (status of [403,404,500,0]) assert.equal(await todoFrozen(),true);
  status = 200;
  record += " ";
  assert.equal(await todoFrozen(),true);
  for (const invalid of [{revision:2}, {schemaVersion:2}, {authority:"github"},
    {authority:"paused"}, {authority:"todo",issueWorkloadWrites:true},
    {todoWrites:false}, {repositories:[]}, {unknown:true}, {project:""},
    {decision:"https://example.test"}, {effectiveUTC:"2999-01-01T00:00:00Z"}]) {
    record = config(repo,invalid);
    pin(record);
    assert.equal(await todoFrozen(),true);
  }
  record = "{";
  pin(record);
  assert.equal(await todoFrozen(),true);
  for (const path of ["docs/archive/workload/F/TODO.md",
    "docs/plans/2026-12-30-vibes-coder-admin-2/authority.json",
    "content/../content/TODO.md"]) await assert.rejects(checkTodoWrite(path));
  // Authority changes between request entry and the shared helper.
  record = config(repo);
  pin(record);
  const blob = "a".repeat(40);
  let puts = 0;
  mock.mock.mockImplementation(async (url: string, init: RequestInit) => {
    if (String(url).endsWith("ref=main")) {
      const old = record;
      record = config(repo,{authority:"paused",todoWrites:false});
      return new Response(old);
    }
    if (init.method === "PUT") puts++;
    return Response.json({sha:blob,content:Buffer.from("old").toString("base64")});
  });
  assert.equal((await updateTodo({content:"new",blobSha:blob})).isError,true);
  assert.equal(puts,0);
});

test("authenticated editing and syndication do not depend on workload authority", async t => {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  Object.assign(process.env, { SESSION_SECRET:"fixture", GITHUB_REPO:"test/content",
    GITHUB_TOKEN:"fixture", DEVTO_API_KEY:"fixture", TODO_WRITE_MODE:"frozen" });
  const token = await createSession();
  t.mock.method(createRequire(import.meta.url)("next/headers"), "cookies",
    async () => ({ get: () => ({ value: token }) }));
  let raw = "---\ntitle: Fixture\ndate: '2027-01-01'\ntags: [test]\npublished: true\n---\nOriginal";
  let sha = "a".repeat(40), sends = 0, puts = 0;
  t.mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
    if (String(url) === "https://dev.to/api/articles") {
      const article = JSON.parse(String(opts.body)).article;
      assert.equal(article.canonical_url,"https://vibescoder.dev/posts/fixture");
      assert.match(article.body_markdown,/Edited/);
      sends++;
      raw += "\nConcurrent update";
      sha = "e".repeat(40);
      return Response.json({url:"https://example.test/fixture",id:1});
    }
    assert.equal(String(url),"https://api.github.com/repos/test/content/contents/content/posts/fixture.mdx");
    if (opts.method === "PUT") {
      const data = JSON.parse(String(opts.body));
      assert.equal(data.sha,sha);
      raw = Buffer.from(data.content,"base64").toString();
      sha = String(++puts).repeat(40);
      return Response.json({commit:{sha:"f".repeat(40)}});
    }
    return Response.json({sha,content:Buffer.from(raw).toString("base64")});
  });
  const req = (revision:string) => new NextRequest("https://example.test/api/posts",{
    method:"PUT",body:JSON.stringify({slug:"fixture",sha:revision,content:raw.replace("Original","Edited")})});
  assert.equal((await edit(req("b".repeat(40)))).status,409);
  assert.equal((await edit(req(sha))).status,200);
  const res = await syndicate(new NextRequest("https://example.test/api/syndicate/devto",{
    method:"POST",body:JSON.stringify({slug:"fixture"})}));
  assert.equal(res.status,200);
  assert.match(raw,/devtoUrl: .*example.test/);
  assert.match(raw,/Concurrent update/);
  assert.deepEqual([puts,sends],[2,1]);
});
