import { z } from "zod";

const text = z.string().max(200);
const workSchema = z.object({
  harness: text,
  models: z.array(text).max(20).optional(),
  equipment: z.array(text).max(20).optional(),
  runtime: text.optional(),
}).strict();
const editorialSchema = z.object({
  role: z.enum(["draft", "edit", "publish"]),
  harness: text,
  models: z.array(text).max(20).optional(),
}).strict();

/** Optional attribution, deliberately independent of publication dates. */
export const productionSchema = z.object({
  work: z.array(workSchema).max(20).optional(),
  editorial: z.array(editorialSchema).max(20).optional(),
}).strict();
export type Production = z.infer<typeof productionSchema>;

export function parseProduction(value: unknown): Production | undefined {
  const parsed = productionSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function productionRows(value: unknown): { label: string; detail: string }[] {
  const production = parseProduction(value);
  if (!production) return [];
  return [
    ...(production.work ?? []).filter((entry) => entry.harness.trim()).map((entry) => ({
      label: "Project work",
      detail: [entry.harness, ...(entry.models ?? []), ...(entry.equipment ?? []), entry.runtime].filter((value) => value?.trim()).join(" · "),
    })),
    ...(production.editorial ?? []).filter((entry) => entry.harness.trim()).map((entry) => ({
      label: { draft: "Draft", edit: "Editing", publish: "Publishing" }[entry.role],
      detail: [entry.harness, ...(entry.models ?? [])].filter((value) => value.trim()).join(" · "),
    })),
  ];
}

// Escape Markdown/MDX syntax: attribution is plain text, never executable MDX.
function escapeMarkdown(value: string): string {
  return value.replace(/[\\`*_[\]{}<>!#|~$]/g, (char) => `&#${char.charCodeAt(0)};`).replace(/[\r\n]/g, " ");
}

export function appendProductionMarkdown(content: string, value: unknown): string {
  const rows = productionRows(value);
  if (!rows.length) return content;
  return `${content.trimEnd()}\n\n## Behind this post\n\n${rows.map(({ label, detail }) => `- **${label}:** ${escapeMarkdown(detail)}`).join("\n")}\n`;
}
