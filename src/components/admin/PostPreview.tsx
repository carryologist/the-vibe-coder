"use client";

import { ProductionEditor } from "@/components/admin/ProductionEditor";
import { useState } from "react";
import { DraftReadinessChecklist } from "@/components/admin/DraftReadinessChecklist";

interface PostPreviewProps {
  mdx: string;
  onMdxChange: (value: string) => void;
  onPublish: (slug: string) => void;
  publishing: boolean;
  editSlug?: string;
}

export function PostPreview({
  mdx,
  onMdxChange,
  onPublish,
  publishing,
  editSlug,
}: PostPreviewProps) {
  const [slug, setSlug] = useState(() => {
    if (editSlug) return editSlug;
    // Match title in single or double quotes.
    const titleMatch = mdx.match(/title:\s*['"]([^'"]+)['"]/);
    if (titleMatch) {
      return titleMatch[1]
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
    }
    return `post-${Date.now()}`;
  });

  const isEditing = Boolean(editSlug);

  return (
    <div className="flex flex-col gap-4">
      <h2 className="font-mono text-xs uppercase tracking-widest text-primary">
        {`// ${isEditing ? "Updated Post" : "Draft Preview"}`}
      </h2>

      <ProductionEditor mdx={mdx} onChange={onMdxChange} />

      <textarea
        value={mdx}
        onChange={(e) => onMdxChange(e.target.value)}
        rows={24}
        className="w-full resize-y rounded-xl border border-outline-variant bg-bg px-4 py-3 font-mono text-xs leading-relaxed text-on-surface outline-none transition-colors focus:border-primary/50"
      />

      <DraftReadinessChecklist mdx={mdx} slug={slug} />

      <div className="flex items-end gap-4">
        <div className="flex flex-col gap-1">
          <label className="font-mono text-[11px] text-on-surface-variant">Slug</label>
          <input
            type="text"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            disabled={isEditing}
            className="rounded-lg border border-outline-variant bg-bg px-3 py-2 font-mono text-sm text-on-surface outline-none transition-colors focus:border-primary/50 disabled:opacity-60"
          />
        </div>

        <button
          onClick={() => onPublish(slug)}
          disabled={publishing || !mdx.trim() || !slug.trim()}
          className="rounded-lg bg-primary px-6 py-2.5 font-mono text-sm font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {publishing
            ? isEditing
              ? "Updating..."
              : "Saving..."
            : isEditing
              ? "Update on GitHub"
              : "Save Draft"}
        </button>
      </div>
    </div>
  );
}
