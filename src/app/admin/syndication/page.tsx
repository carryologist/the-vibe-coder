import type { Metadata } from "next";
import { getAdminPostListingLive } from "@/lib/admin-posts";
import { AdminPostIssues } from "@/components/admin/AdminPostIssues";
import SyndicationDashboard from "@/components/admin/SyndicationDashboard";

export const metadata: Metadata = {
  title: "Syndication — Admin",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function SyndicationPage() {
  const { posts: allPosts, issues } = await getAdminPostListingLive();
  const posts = allPosts.map(
    ({ slug, title, date, published, devtoUrl, tags }) => ({
      slug,
      title,
      date,
      published,
      devtoUrl,
      tags,
    })
  );

  return (
    <div>
      <h1 className="font-mono text-xs uppercase tracking-widest text-primary mb-8">
        {"// Syndication"}
      </h1>
      <AdminPostIssues issues={issues} />
      <SyndicationDashboard posts={posts} />
    </div>
  );
}
