import { createHash } from "node:crypto";
import { z } from "zod";

const record = "docs/plans/2026-12-30-vibes-coder-admin-2/authority.json";
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const repoName = z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/);
const authority = z.object({
  schemaVersion: z.literal(1),
  revision: z.number().int().positive(),
  authority: z.enum(["todo", "paused", "github"]),
  todoWrites: z.boolean(),
  issueWorkloadWrites: z.boolean(),
  effectiveUTC: z.string().datetime(),
  decision: z.string().url(),
  sourceCommit: sha,
  sourceBlob: sha,
  registerRevision: sha,
  project: z.string().regex(/^PVT_[\w-]+$/),
  repositories: z.array(repoName).length(3),
  holds: z.literal("cutover-readiness.md#exception-index"),
}).strict();

// Independent release pin covers every field, including project and source IDs.
// Never cache a positive decision between calls or infer it from a failed read.
export async function todoFrozen(): Promise<boolean> {
  const { GITHUB_REPO: repo, GITHUB_TOKEN: token, TODO_AUTHORITY_SHA256: pin } = process.env;
  if (process.env.TODO_WRITE_MODE !== "legacy" || !token || !repo ||
      !repoName.safeParse(repo).success || !pin || !/^[a-f0-9]{64}$/.test(pin)) return true;
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/contents/${record}?ref=main`, {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github.raw+json" },
    });
    if (res.status !== 200) return true;
    const text = await res.text();
    if (createHash("sha256").update(text).digest("hex") !== pin) return true;
    const a = authority.parse(JSON.parse(text));
    return a.authority !== "todo" || !a.todoWrites || a.issueWorkloadWrites ||
      a.revision !== 1 || Date.parse(a.effectiveUTC) > Date.now() ||
      a.repositories[0] !== repo || new Set(a.repositories).size !== 3 ||
      a.decision !== `https://github.com/${repo}/commit/${a.sourceCommit}`;
  } catch {
    return true;
  }
}

export async function checkTodoWrite(path: string) {
  const parts = path.replaceAll("\\", "/").split("/");
  const name = parts.filter(Boolean).join("/").toLowerCase();
  if (parts.includes("..") || parts.includes(".") || name === record ||
      name.startsWith("docs/archive/workload/") ||
      (name === "content/todo.md" && await todoFrozen())) {
    throw new Error("TODO is read-only");
  }
}
