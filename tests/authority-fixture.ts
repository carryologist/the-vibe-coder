import { createHash } from "node:crypto";

export function config(repo: string, overrides: Record<string, unknown> = {}) {
  const sourceCommit = "a".repeat(40);
  return JSON.stringify({
    schemaVersion: 1, revision: 1, authority: "todo", todoWrites: true,
    issueWorkloadWrites: false, effectiveUTC: "2020-01-01T00:00:00Z",
    decision: `https://github.com/${repo}/commit/${sourceCommit}`,
    sourceCommit, sourceBlob: "b".repeat(40), registerRevision: "c".repeat(40),
    project: "PVT_fixture", repositories: [repo,"test/router","test/templates"],
    holds: "cutover-readiness.md#exception-index", ...overrides,
  });
}

export function pin(text: string) {
  process.env.TODO_AUTHORITY_SHA256 = createHash("sha256").update(text).digest("hex");
}
