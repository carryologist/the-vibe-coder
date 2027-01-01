import { todoFrozen } from "@/lib/todo-freeze";
import { NextRequest, NextResponse } from "next/server";
import { readFileWithSha, commitFile, GitHubConflictError } from "@/lib/github";
import { reorderUpNext, TodoConflictError } from "@/lib/todo";
import { requireAdmin } from "@/lib/require-admin";

const TODO_PATH = "content/TODO.md";
const conflict = () => NextResponse.json(
  { error: "TODO.md changed. Reload and reconcile the order before saving." },
  { status: 409 }
);

export async function PUT(request: NextRequest) {
  const unauthorized = await requireAdmin();
  if (unauthorized) return unauthorized;
  if (await todoFrozen()) return NextResponse.json({ error: "TODO is read-only" }, { status: 410 });

  const body = await request.json().catch(() => null);
  if (!body || !Array.isArray(body.order) || !body.order.every(Number.isInteger)) {
    return NextResponse.json({ error: "Expected an array of original row positions." }, { status: 400 });
  }
  if (typeof body.blobSha !== "string" || !/^[0-9a-f]{40}$/.test(body.blobSha)) {
    return NextResponse.json({ error: "Reload to obtain the original TODO revision." }, { status: 400 });
  }

  const current = await readFileWithSha(TODO_PATH).catch(() => null);
  if (!current) return NextResponse.json({ error: "TODO unavailable." }, { status: 503 });
  if (current.sha !== body.blobSha) return conflict();

  let updated: string;
  try {
    updated = reorderUpNext(current.content, body.order);
  } catch (error) {
    if (error instanceof TodoConflictError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
  if (updated === current.content) {
    return NextResponse.json({ success: true, changed: false, blobSha: current.sha });
  }

  let commitSha: string;
  try {
    commitSha = await commitFile(TODO_PATH, updated, "chore: reorder Up Next backlog", {
      expectedSha: current.sha,
    });
  } catch (error) {
    if (error instanceof GitHubConflictError) return conflict();
    return NextResponse.json(
      { error: "Save outcome unknown. Check history before retrying." }, { status: 502 }
    );
  }
  const saved = await readFileWithSha(TODO_PATH).catch(() => null);
  if (!saved || saved.content !== updated || saved.sha === current.sha || !/^[0-9a-f]{40}$/.test(saved.sha)) {
    return NextResponse.json(
      { error: "Could not verify the saved order. Reload and check history.", commitSha },
      { status: 502 }
    );
  }
  return NextResponse.json({ success: true, changed: true, commitSha, blobSha: saved.sha });
}
