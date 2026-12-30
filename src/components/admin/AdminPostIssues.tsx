import type { AdminPostIssue } from "@/lib/admin-posts";

export function AdminPostIssues({ issues }: { issues: AdminPostIssue[] }) {
  if (issues.length === 0) return null;
  const repo = process.env.GITHUB_REPO;
  const repoUrl = repo && /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)
    ? `https://github.com/${repo}/blob/HEAD/content/posts/` : null;

  return (
    <aside role="alert" className="mb-6 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3">
      <h2 className="font-mono text-sm font-medium text-on-surface">
        {issues.length} {issues.length === 1 ? "post skipped" : "posts skipped"}
      </h2>
      <p className="mt-1 text-xs text-on-surface-variant">
        These posts have invalid frontmatter and are excluded from lists, counts, and actions.
        Correct the files in the content repository, then refresh.
      </p>
      <ul className="mt-3 space-y-2">
        {issues.map(({ filename, reason }) => (
          <li key={filename} className="font-mono text-xs text-on-surface">
            {repoUrl ? (
              <a href={repoUrl + encodeURIComponent(filename)} target="_blank" rel="noreferrer" className="break-all underline hover:text-primary">
                {filename}
              </a>
            ) : <span className="break-all">{filename}</span>}
            <p className="mt-0.5 text-on-surface-variant">{reason}</p>
          </li>
        ))}
      </ul>
    </aside>
  );
}
