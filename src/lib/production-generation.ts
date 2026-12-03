import matter from "./safe-matter";
import { productionSchema, type Production } from "./production";

/** Model output cannot author provenance. Preserve it from the original file. */
export function recordGeneration(mdx: string, originalMdx: string | undefined, model: string): string {
  const source = matter(mdx);
  const parsed = { ...source, data: structuredClone(source.data) };
  const original = originalMdx ? matter(originalMdx) : null;
  // A legacy post remains opted out even if the generated response invents metadata.
  if (original && original.data.production == null) {
    delete parsed.data.production;
  } else {
    const production: Production = original?.data.production == null
      ? {}
      : productionSchema.parse(original.data.production);
    const entry = {
      role: original ? "edit" as const : "draft" as const,
      harness: "Vibes Coder admin",
      models: [model],
    };
    const editorial = [...(production.editorial ?? [])];
    if (!editorial.some((item) => item.role === entry.role && item.harness === entry.harness && item.models?.length === 1 && item.models[0] === model)) {
      editorial.push(entry);
    }
    parsed.data.production = { ...production, editorial };
  }
  return matter.stringify(parsed.content, parsed.data);
}
