"use client";

import { parseDocument } from "yaml";
import { parseProduction, type Production } from "@/lib/production";

type Props = { mdx: string; onChange: (mdx: string) => void };

/** Edit only the attribution key; keep body and other YAML keys intact. */
export function ProductionEditor({ mdx, onChange }: Props) {
  const match = mdx.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return null;
  const document = parseDocument(match[1]);
  if (document.errors.length) return <p role="alert">Fix the frontmatter YAML to edit attribution.</p>;
  const raw: unknown = document.toJS()?.production;
  const production = parseProduction(raw);
  if (raw != null && !production) return <p role="alert">Invalid production metadata. Correct it in the MDX editor below.</p>;
  const value: Production = production ?? {};
  function update(next: Production | null) {
    if (next === null) document.delete("production");
    else document.set("production", next);
    onChange(`---\n${document.toString()}---\n${mdx.slice(match![0].length)}`);
  }
  const inputClass = "mt-1 w-full rounded border border-outline-variant bg-bg p-2 text-sm text-on-surface";
  return (
    <details className="mb-4 rounded-xl border border-outline-variant p-4">
      <summary className="cursor-pointer font-medium">Behind this post</summary>
      <p className="my-3 text-sm text-on-surface-variant">Record tools actually used. Leave unknown details blank. Enter one model or machine per line.</p>
      {(value.work ?? []).map((entry, index) => (
        <fieldset key={index} className="my-4 space-y-2 border-t border-outline-variant pt-3">
          <legend>Project work {index + 1}</legend>
          {(["harness", "runtime", "models", "equipment"] as const).map((key) => (
            <label key={key} className="block text-sm">{{ harness: "Agent / harness", runtime: "Runtime (optional)", models: "Models", equipment: "Equipment" }[key]}
              <textarea rows={key === "models" || key === "equipment" ? 2 : 1} className={inputClass}
                value={Array.isArray(entry[key]) ? entry[key]!.join("\n") : entry[key] ?? ""}
                onChange={(event) => {
                  const work = [...(value.work ?? [])];
                  const text = event.target.value;
                  work[index] = { ...entry, [key]: key === "models" || key === "equipment" ? text.split("\n") : text };
                  update({ ...value, work });
                }} />
            </label>
          ))}
          <button type="button" className="text-sm underline" onClick={() => update({ ...value, work: value.work?.filter((_, i) => i !== index) })}>Remove project entry</button>
        </fieldset>
      ))}
      {(value.editorial ?? []).map((entry, index) => (
        <fieldset key={index} className="my-4 space-y-2 border-t border-outline-variant pt-3">
          <legend>Editorial step {index + 1}</legend>
          <label className="block text-sm">Role
            <select className={inputClass} value={entry.role} onChange={(event) => {
              const editorial = [...(value.editorial ?? [])];
              editorial[index] = { ...entry, role: event.target.value as "draft" | "edit" | "publish" };
              update({ ...value, editorial });
            }}><option value="draft">Draft</option><option value="edit">Editing</option><option value="publish">Publishing</option></select>
          </label>
          {(["harness", "models"] as const).map((key) => (
            <label key={key} className="block text-sm">{key === "harness" ? "Agent / harness" : "Models (optional)"}
              <textarea rows={key === "models" ? 2 : 1} className={inputClass} value={key === "models" ? (entry.models ?? []).join("\n") : entry.harness}
                onChange={(event) => {
                  const editorial = [...(value.editorial ?? [])];
                  editorial[index] = { ...entry, [key]: key === "models" ? event.target.value.split("\n") : event.target.value };
                  update({ ...value, editorial });
                }} />
            </label>
          ))}
          <button type="button" className="text-sm underline" onClick={() => update({ ...value, editorial: value.editorial?.filter((_, i) => i !== index) })}>Remove editorial step</button>
        </fieldset>
      ))}
      <div className="mt-3 flex flex-wrap gap-4 text-sm">
        <button type="button" className="underline" onClick={() => update({ ...value, work: [...(value.work ?? []), { harness: "" }] })}>Add project work</button>
        <button type="button" className="underline" onClick={() => update({ ...value, editorial: [...(value.editorial ?? []), { role: "draft", harness: "" }] })}>Add editorial step</button>
        {production && <button type="button" className="underline" onClick={() => update(null)}>Remove attribution</button>}
      </div>
    </details>
  );
}
