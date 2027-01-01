// Read-only + reorder-only admin surface for content/TODO.md's "Up Next"
// checklist.
//
// Deliberately not a full Markdown renderer (no new remark/rehype
// dependency) — this is a lightweight mirror for scanning the backlog
// without leaving the site, not a replacement for editing the file
// directly in the content repo. See content/TODO.md's own Site Features
// backlog entry for the "simplest version" scope this implements.
//
// Reordering intentionally never touches item text or checked state —
// only the line order within the "## Up Next" section changes. Saving is
// an explicit, single action (one commit for however many positions
// moved), not an autosave-per-drag, so dragging several items around
// doesn't fire a Vercel deploy per move.

import { readFileWithSha } from "./github";

export interface TodoItem {
  checked: boolean;
  /** Raw text after the `- [ ] `/`- [x] ` marker, light markdown intact. */
  text: string;
}

const TODO_PATH = "content/TODO.md";
const SECTION_HEADING = "## Up Next";

/**
 * Thrown when the file on disk no longer matches what the client had
 * loaded (someone edited Up Next elsewhere between load and save) — the
 * API route maps this to an HTTP 409 so the client can ask for a refresh
 * instead of silently reordering the wrong items.
 */
export class TodoConflictError extends Error {}

interface UpNextSection {
  lines: string[];
  /** Line indices (into `lines`) of each `- [ ]`/`- [x]` bullet, in
   * on-disk order. */
  bulletLineIndices: number[];
  items: TodoItem[];
}

function parseUpNextSection(raw: string): UpNextSection | null {
  const lines = raw.split("\n");
  const startIdx = lines.findIndex((l) => l.trim() === SECTION_HEADING);
  if (startIdx === -1) return null;

  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }

  const bulletLineIndices: number[] = [];
  const items: TodoItem[] = [];
  for (let i = startIdx + 1; i < endIdx; i++) {
    const match = lines[i].replace(/\r$/, "").match(/^-\s\[([ xX])\]\s*(.*)$/);
    if (match) {
      bulletLineIndices.push(i);
      items.push({ checked: match[1].toLowerCase() === "x", text: match[2] });
    }
  }

  return { lines, bulletLineIndices, items };
}

/** The displayed order and the save precondition must come from one read. */
export async function getUpNextSnapshot() {
  const file = await readFileWithSha(TODO_PATH);
  if (!file) return null;
  const section = parseUpNextSection(file.content);
  return section ? { blobSha: file.sha, items: section.items } : null;
}

export async function getUpNextItems(): Promise<TodoItem[]> {
  return (await getUpNextSnapshot())?.items ?? [];
}

/** Order contains zero-based positions from the exact snapshot the user saw.
 * Move original lines verbatim so duplicate text, checkbox case and spacing survive.
 */
export function reorderUpNext(raw: string, order: number[]): string {
  const section = parseUpNextSection(raw);
  if (!section) throw new TodoConflictError("Up Next section missing.");
  const { lines, bulletLineIndices } = section;
  if (
    order.length !== bulletLineIndices.length ||
    new Set(order).size !== order.length ||
    order.some(i => !Number.isInteger(i) || i < 0 || i >= order.length)
  ) {
    throw new TodoConflictError("Order must include each original position exactly once.");
  }

  const result = [...lines];
  bulletLineIndices.forEach((destination, i) => {
    const source = lines[bulletLineIndices[order[i]]];
    // Preserve the destination line ending, even for an unterminated last line.
    result[destination] = source.replace(/\r$/, "") + (lines[destination].endsWith("\r") ? "\r" : "");
  });
  return result.join("\n");
}

// Escapes the five HTML-significant characters. Quotes are included
// because the escaped text is interpolated into double-quoted attribute
// values (the `href` in renderInlineMarkdown), where an unescaped quote
// would close the attribute and let following text become new attributes.
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Very small, intentionally non-exhaustive inline Markdown -> HTML pass:
 * links, inline code, bold. Good enough for TODO.md's bullet style
 * (prose with the occasional `code`, **emphasis**, and `[link](url)`)
 * without pulling in a full Markdown pipeline for a read-only mirror.
 * Escapes HTML first so the raw file content can't inject markup.
 */
export function renderInlineMarkdown(text: string): string {
  let html = escapeHtml(text);
  html = html.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)"'<>]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer" class="text-primary underline underline-offset-2 hover:text-primary/80">$1</a>'
  );
  html = html.replace(
    /`([^`]+)`/g,
    '<code class="rounded bg-surface-high px-1 py-0.5 font-mono text-[0.85em]">$1</code>'
  );
  html = html.replace(
    /\*\*([^*]+)\*\*/g,
    '<strong class="text-on-surface font-medium">$1</strong>'
  );
  return html;
}
