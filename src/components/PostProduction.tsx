import { productionRows } from "@/lib/production";

export function PostProduction({ production }: { production: unknown }) {
  const rows = productionRows(production);
  if (!rows.length) return null;
  return (
    <section aria-labelledby="post-production-heading" className="my-10 rounded-xl border border-outline-variant bg-surface/30 p-5 sm:p-6">
      <h2 id="post-production-heading" className="mb-4 text-lg font-semibold text-on-surface">Behind this post</h2>
      <dl className="space-y-3 text-sm">
        {rows.map(({ label, detail }, index) => (
          <div key={`${label}-${index}`} className="sm:grid sm:grid-cols-[8rem_1fr] sm:gap-4">
            <dt className="font-medium text-on-surface">{label}</dt>
            <dd className="break-words text-on-surface-variant">{detail}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
