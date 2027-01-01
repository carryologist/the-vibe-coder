import { todoFrozen } from "@/lib/todo-freeze";
import { z } from "zod";
import { commitFile, GitHubConflictError, readFileWithSha } from "./github";
import { mcpLog } from "./mcp-log";

const path = "content/TODO.md";
const revision = z.string().regex(/^[0-9a-f]{40}$/);
const sections = ["Up Next", "Ideas / Backlog", "Active Editorial Sources"] as const;

export const todoReadSchema = z.object({
  section: z.enum(sections).optional().describe("Return open checklist previews in this section only."),
  cursor: z.string().max(80).optional().describe("Pass nextCursor alone to continue the same snapshot."),
}).strict();

export const todoWriteSchema = z.object({
  content: z.string().min(1).describe("Complete edited TODO.md from a full read. Never submit previews."),
  blobSha: revision.describe("Original file blobSha returned by get_todo({}) before editing."),
}).strict();

function reply(data: Record<string, unknown>, failed = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    ...(failed ? { isError: true } : {}),
  };
}

function conflict() {
  return reply({ error: "conflict", message: "TODO changed. Read again and reconcile before continuing." }, true);
}

async function snapshot() {
  const file = await readFileWithSha(path).catch(() => null);
  return file && revision.safeParse(file.sha).success && file.content.trim() ? file : null;
}

export async function getTodo({ section, cursor }: z.infer<typeof todoReadSchema>) {
  mcpLog("get_todo", "read");
  let offset = 0;
  let expected: string | undefined;
  if (cursor !== undefined) {
    const match = /^([0-9a-f]{40}):([0-2]):([1-9]\d{0,6})$/.exec(cursor);
    if (!match || section !== undefined) return reply({ error: "invalid_cursor" }, true);
    expected = match[1];
    section = sections[Number(match[2])];
    offset = Number(match[3]);
  }

  const file = await snapshot();
  if (!file) return reply({ error: "todo_unavailable" }, true);
  const { content, sha: blobSha } = file;
  if (expected && expected !== blobSha) return conflict();
  const mode = await todoFrozen() ? { readOnly: true } : {};
  if (!section) return reply({ content, blobSha, ...mode });

  const lines = content.split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === `## ${section}`);
  if (start < 0) return reply({ error: "section_missing" }, true);
  const items = [];
  let total = 0;
  for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) {
    const match = /^-\s\[ \]\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    total++;
    if (total <= offset || items.length === 5) continue;
    const chars = Array.from(match[1]);
    items.push({ line: i + 1, preview: chars.slice(0, 160).join(""), truncated: chars.length > 160 });
  }
  if (offset && offset >= total) return reply({ error: "invalid_cursor" }, true);
  const next = offset + items.length;
  const nextCursor = next < total ? `${blobSha}:${sections.indexOf(section)}:${next}` : null;
  return reply({ section, blobSha, total, items, nextCursor, ...mode });
}

export async function updateTodo({ content, blobSha }: z.infer<typeof todoWriteSchema>) {
  mcpLog("update_todo", "write");
  if (await todoFrozen()) return reply({ error: "todo_read_only" }, true);
  if (!content.trim()) return reply({ error: "empty_content" }, true);
  const current = await snapshot();
  if (!current) return reply({ error: "todo_unavailable" }, true);
  if (current.sha !== blobSha) return conflict();
  if (current.content === content) return reply({ success: true, changed: false, blobSha, sha: null });

  let sha: string;
  try {
    sha = await commitFile(path, content, "[mcp] chore: update TODO.md", { expectedSha: blobSha });
  } catch (error) {
    if (error instanceof GitHubConflictError) return conflict();
    // A transport failure may follow a successful PUT. Never retry a full replacement.
    return reply({ error: "write_unconfirmed", message: "Check history and read again before retrying." }, true);
  }
  if (!revision.safeParse(sha).success) {
    return reply({ error: "write_unconfirmed", message: "Missing commit SHA. Check history before retrying." }, true);
  }
  const saved = await snapshot();
  if (!saved || saved.sha === blobSha || saved.content !== content) {
    return reply({
      error: saved ? "readback_mismatch" : "readback_unavailable",
      sha, message: "Commit returned. Verify history and current content. Do not replay.",
    }, true);
  }
  return reply({ success: true, changed: true, sha, blobSha: saved.sha });
}
