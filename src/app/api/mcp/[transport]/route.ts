import { validateMcpRequest } from "@/lib/mcp-input";
import { getAnalyticsSummary } from "@/lib/analytics";
import { productionSchema } from "@/lib/production";
import { appendProductionMarkdown } from "@/lib/production";
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import matter from "@/lib/safe-matter";
import { Redis } from "@upstash/redis";
import {
  commitFile,
  readFile,
  readFileWithSha,
  updateFile,
  deleteFile,
} from "@/lib/github";
import { listDirectory } from "@/lib/github-list";
import { isValidApiToken } from "@/lib/mcp-auth";
import { mcpLog } from "@/lib/mcp-log";
import { rateLimit, rateLimitKey } from "@/lib/rate-limit";
import { sanitizeSlug } from "@/lib/slug";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// ---------------------------------------------------------------------------
// CORS — same pattern as fitness-tracker
// ---------------------------------------------------------------------------
function allowedOrigin(req: Request): string | null {
  const origin = req.headers.get("origin");
  if (!origin) return null;
  const allow = new Set<string>();
  if (process.env.APP_BASE_URL)
    allow.add(process.env.APP_BASE_URL.replace(/\/$/, ""));
  if (process.env.VERCEL_URL)
    allow.add(`https://${process.env.VERCEL_URL}`);
  if (process.env.NODE_ENV !== "production") {
    allow.add("http://localhost:3000");
    allow.add("http://127.0.0.1:3000");
  }
  return allow.has(origin) ? origin : null;
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = allowedOrigin(req);
  if (!origin) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers":
      "authorization, content-type, mcp-session-id",
    "access-control-max-age": "600",
    vary: "origin",
  };
}

// ---------------------------------------------------------------------------
// Rate limiting — Redis-backed, per-IP
//
// Previously an in-memory Map keyed by IP. That degrades badly on
// Vercel: each serverless instance gets its own Map, so a client
// landing on N different cold-started instances effectively gets N
// times the limit. Switched to the same Upstash-backed limiter used
// for login and analytics, which is shared across every instance.
// Fails open (see lib/rate-limit.ts) if Redis is unreachable or
// unconfigured, matching every other non-credential rate-limited route
// in the app.
//
// The bucket is keyed by `rateLimitKey`, which uses only
// platform-supplied IP headers. Reading the left-most `x-forwarded-for`
// entry (the previous implementation) let a caller mint a fresh bucket
// per request by setting that header itself.
// ---------------------------------------------------------------------------
const MCP_RATE_LIMIT = 120;
const MCP_RATE_WINDOW_SECONDS = 60;

async function checkRateLimit(req: Request): Promise<Response | null> {
  const rl = await rateLimit(
    rateLimitKey("mcp", req),
    MCP_RATE_LIMIT,
    MCP_RATE_WINDOW_SECONDS,
  );
  if (!rl.ok) {
    return new Response(JSON.stringify({ error: "rate_limited" }), {
      status: 429,
      headers: {
        "retry-after": String(rl.retryAfter),
        "content-type": "application/json",
      },
    });
  }
  return null;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function getRedis() {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return new Redis({ url, token });
}

// ---------------------------------------------------------------------------
// MCP Handler — 16 tools
// ---------------------------------------------------------------------------
// mcp-handler forwards SDK options into each McpServer. Keep the structural
// options object so the SDK's element limit is passed through as well.
const MCP_OPTIONS = {
  serverInfo: { name: "vibescoder", version: "1.0.0" },
  maxToolInputElements: 10_000,
  maxSubscriptions: 0,
  verboseLogs: false,
  telemetry: false as const,
};

const handler = createMcpHandler(
  (server) => {
    // =======================================================================
    // CATEGORY 1: Content Management
    // =======================================================================

    server.registerTool(
      "list_posts",
      {
        description: "List all blog posts with frontmatter metadata. " +
        "Returns slug, title, date, tags, published status, type, and description. " +
        "Supports optional filters by status (published/draft/scheduled), tag, and date range.",
        inputSchema: z.object({
        status: z
          .enum(["all", "published", "draft", "scheduled"])
          .default("all")
          .describe(
            "Filter by status: published, draft, scheduled, or all.",
          ),
        tag: z
          .string()
          .optional()
          .describe("Filter to posts containing this tag."),
        since: z
          .string()
          .optional()
          .describe(
            "Only return posts dated on or after this date (YYYY-MM-DD).",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .default(50)
          .describe("Max posts to return (1-200, default 50)."),
      }),
      },
      async ({ status, tag, since, limit }) => {
        mcpLog("list_posts", "read", { status, tag, since, limit });

        const entries = await listDirectory("content/posts");
        if (!entries) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: "Could not list posts directory",
                }),
              },
            ],
            isError: true,
          };
        }

        const mdxFiles = entries.filter((e) => e.name.endsWith(".mdx"));
        const posts: Record<string, unknown>[] = [];

        for (const file of mdxFiles) {
          const raw = await readFile(file.path);
          if (!raw) continue;

          const { data } = matter(raw);
          const slug = file.name.replace(/\.mdx$/, "");

          // Apply filters
          const isPublished = data.published === true;
          const isScheduled = !isPublished && !!data.publishAt;
          const isDraft = !isPublished && !data.publishAt;

          if (status === "published" && !isPublished) continue;
          if (status === "draft" && !isDraft) continue;
          if (status === "scheduled" && !isScheduled) continue;
          if (tag && !(data.tags || []).includes(tag)) continue;
          if (since && data.date && data.date < since) continue;

          posts.push({
            slug,
            title: data.title,
            date: data.date,
            description: data.description,
            tags: data.tags || [],
            published: data.published,
            type: data.type || "how-to",
            publishAt: data.publishAt || null,
            syndicate: data.syndicate || false,
            devtoUrl: data.devtoUrl || null,
          });
        }

        // Sort by date descending
        posts.sort((a, b) =>
          String(b.date || "").localeCompare(String(a.date || "")),
        );

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                { count: posts.length, posts: posts.slice(0, limit) },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    server.registerTool(
      "get_post",
      {
        description: "Get the full MDX content and frontmatter for a single post by slug.",
        inputSchema: z.object({
        slug: z
          .string()
          .min(1)
          .describe("Post slug (filename without .mdx extension)."),
      }),
      },
      async ({ slug }) => {
        mcpLog("get_post", "read", { slug });
        const safeSlug = sanitizeSlug(slug);
        const raw = await readFile(`content/posts/${safeSlug}.mdx`);
        if (!raw) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: "not_found", slug: safeSlug }),
              },
            ],
            isError: true,
          };
        }

        const { data, content } = matter(raw);
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                { slug: safeSlug, frontmatter: data, content },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    server.registerTool(
      "create_post",
      {
        description: "Create a new MDX blog post in the content repo. " +
        "Sets published: false by default. Commits via GitHub API.",
        inputSchema: z.object({
        slug: z
          .string()
          .min(1)
          .describe(
            "URL slug for the post (e.g. 'my-new-post'). Will be sanitized.",
          ),
        title: z.string().min(1).describe("Post title."),
        date: z
          .string()
          .describe("Post date in YYYY-MM-DD format.")
          .default(new Date().toISOString().split("T")[0]),
        description: z.string().min(1).describe("Post description for SEO/meta."),
        tags: z
          .array(z.string())
          .min(1)
          .describe("Array of tag strings."),
        type: z
          .enum(["how-to", "opinion"])
          .default("how-to")
          .describe("Post type."),
        body: z.string().min(1).describe("MDX body content (without frontmatter)."),
        published: z
          .boolean()
          .default(false)
          .describe("Set to true to publish immediately."),
        publishAt: z
          .string()
          .optional()
          .describe(
            "ISO-8601 timestamp for scheduled publishing (e.g. 2026-06-01T05:00:00-07:00).",
          ),
        production: productionSchema.optional().describe("Behind this post: actual project agents, models, equipment, and editorial tools. Never infer unknown details."),
        sources: z
          .array(z.string())
          .optional()
          .describe("Blog-drafts fodder filenames that fed this post."),
      }),
      },
      async ({
        slug,
        title,
        date,
        description,
        tags,
        type,
        body,
        published,
        publishAt,
        sources,
        production,
      }) => {
        mcpLog("create_post", "write", { slug, title, published });
        const safeSlug = sanitizeSlug(slug);
        const path = `content/posts/${safeSlug}.mdx`;

        // Check if post already exists
        const existing = await readFile(path);
        if (existing) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: "post_exists",
                  slug: safeSlug,
                  hint: "Use update_post to modify existing posts.",
                }),
              },
            ],
            isError: true,
          };
        }

        // Build frontmatter
        const frontmatter: Record<string, unknown> = {
          title,
          date,
          description,
          tags,
          published,
          type,
        };
        if (production) frontmatter.production = production;
        if (publishAt) frontmatter.publishAt = publishAt;
        if (sources && sources.length > 0) frontmatter.sources = sources;

        const mdx = matter.stringify(body, frontmatter);
        const sha = await commitFile(
          path,
          mdx,
          `[mcp] post: create "${safeSlug}"`,
          // Create only. The existence check above races with any other
          // writer; this makes GitHub itself reject an overwrite.
          { expectedSha: null },
        );

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                { success: true, slug: safeSlug, sha, path },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    server.registerTool(
      "update_post",
      {
        description: "Update an existing post's frontmatter and/or body content. " +
        "Only provided fields are changed. Commits via GitHub API.",
        inputSchema: z.object({
        slug: z.string().min(1).describe("Post slug to update."),
        title: z.string().optional().describe("New title."),
        date: z.string().optional().describe("New date (YYYY-MM-DD)."),
        description: z.string().optional().describe("New description."),
        tags: z.array(z.string()).optional().describe("New tags array."),
        type: z.enum(["how-to", "opinion"]).optional().describe("New type."),
        body: z
          .string()
          .optional()
          .describe("New MDX body (replaces entire body)."),
        published: z.boolean().optional().describe("Set published status."),
        publishAt: z
          .string()
          .nullable()
          .optional()
          .describe("Set or clear scheduled publish time."),
        syndicate: z.boolean().optional().describe("Set syndication flag."),
        production: productionSchema.nullable().optional().describe("Replace attribution; omit to preserve; null to remove."),
        changelog_summary: z
          .string()
          .optional()
          .describe(
            "If provided, adds a changelog entry with today's date and this summary.",
          ),
      }),
      },
      async ({
        slug,
        title,
        date,
        description,
        tags,
        type,
        body,
        published,
        publishAt,
        syndicate,
        changelog_summary,
        production,
      }) => {
        mcpLog("update_post", "write", { slug, fields: { title, date, published } });
        const safeSlug = sanitizeSlug(slug);
        const path = `content/posts/${safeSlug}.mdx`;

        const current = await readFileWithSha(path);
        if (!current) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: "not_found", slug: safeSlug }),
              },
            ],
            isError: true,
          };
        }

        const parsed = matter(current.content);

        // Update frontmatter fields (only those provided)
        if (title !== undefined) parsed.data.title = title;
        if (date !== undefined) parsed.data.date = date;
        if (description !== undefined) parsed.data.description = description;
        if (tags !== undefined) parsed.data.tags = tags;
        if (type !== undefined) parsed.data.type = type;
        if (syndicate !== undefined) parsed.data.syndicate = syndicate;

        if (production === null) delete parsed.data.production;
        else if (production !== undefined) parsed.data.production = production;

        // Handle publish state transitions
        if (published !== undefined) {
          const wasDraft = parsed.data.published === false;
          parsed.data.published = published;
          // Stamp today's date when publishing a draft
          if (wasDraft && published === true) {
            parsed.data.date = new Date().toISOString().split("T")[0];
          }
        }

        if (publishAt !== undefined) {
          if (publishAt === null) {
            delete parsed.data.publishAt;
          } else {
            parsed.data.publishAt = publishAt;
          }
        }

        // Update body if provided
        const content = body !== undefined ? body : parsed.content;

        // Add changelog entry if summary provided
        if (changelog_summary) {
          const changelog = Array.isArray(parsed.data.changelog)
            ? parsed.data.changelog
            : [];
          changelog.unshift({
            date: new Date().toISOString().split("T")[0],
            summary: changelog_summary,
          });
          parsed.data.changelog = changelog;
        }

        const mdx = matter.stringify(content, parsed.data);
        const sha = await commitFile(
          path,
          mdx,
          `[mcp] post: update "${safeSlug}"`,
          // Pin to the blob we read above so a concurrent edit from the
          // admin UI is rejected instead of silently overwritten.
          { expectedSha: current.sha },
        );

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                { success: true, slug: safeSlug, sha, path },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    server.registerTool(
      "publish_post",
      {
        description: "Publish a draft post (flip published: false → true). " +
        "Optionally set a publishAt time for scheduled publishing instead. " +
        "Triggers a Vercel deploy after publishing.",
        inputSchema: z.object({
        slug: z.string().min(1).describe("Post slug to publish."),
        publishAt: z
          .string()
          .optional()
          .describe(
            "If provided, schedule for this time (ISO-8601) instead of publishing immediately.",
          ),
      }),
      },
      async ({ slug, publishAt }) => {
        mcpLog("publish_post", "write", { slug, publishAt });
        const safeSlug = sanitizeSlug(slug);
        const path = `content/posts/${safeSlug}.mdx`;

        const current = await readFileWithSha(path);
        if (!current) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: "not_found", slug: safeSlug }),
              },
            ],
            isError: true,
          };
        }

        const parsed = matter(current.content);

        if (publishAt) {
          // Schedule instead of immediate publish
          parsed.data.publishAt = publishAt;
          const mdx = matter.stringify(parsed.content, parsed.data);
          const sha = await commitFile(
            path,
            mdx,
            `[mcp] post: schedule "${safeSlug}" for ${publishAt}`,
            { expectedSha: current.sha },
          );
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(
                  {
                    success: true,
                    slug: safeSlug,
                    action: "scheduled",
                    publishAt,
                    sha,
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        }

        // Immediate publish
        parsed.data.published = true;
        parsed.data.date = new Date().toISOString().split("T")[0];
        delete parsed.data.publishAt;

        const mdx = matter.stringify(parsed.content, parsed.data);
        const sha = await commitFile(
          path,
          mdx,
          `[mcp] post: publish "${safeSlug}"`,
          { expectedSha: current.sha },
        );

        // The content repository workflow owns publication deployments.
        const deployResult = { managedBy: "content-workflow" };

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  success: true,
                  slug: safeSlug,
                  action: "published",
                  sha,
                  deploy: deployResult,
                },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    server.registerTool(
      "unpublish_post",
      {
        description: "Unpublish a post (flip published: true → false). Triggers a Vercel deploy.",
        inputSchema: z.object({
        slug: z.string().min(1).describe("Post slug to unpublish."),
      }),
      },
      async ({ slug }) => {
        mcpLog("unpublish_post", "write", { slug });
        const safeSlug = sanitizeSlug(slug);
        const path = `content/posts/${safeSlug}.mdx`;

        const current = await readFileWithSha(path);
        if (!current) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: "not_found", slug: safeSlug }),
              },
            ],
            isError: true,
          };
        }

        const parsed = matter(current.content);
        parsed.data.published = false;
        const mdx = matter.stringify(parsed.content, parsed.data);
        const sha = await commitFile(
          path,
          mdx,
          `[mcp] post: unpublish "${safeSlug}"`,
          { expectedSha: current.sha },
        );

        const deployResult = { managedBy: "content-workflow" };

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  success: true,
                  slug: safeSlug,
                  action: "unpublished",
                  sha,
                  deploy: deployResult,
                },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    server.registerTool(
      "delete_post",
      {
        description: "Delete a post from the content repo. This is permanent — the post " +
        "file is removed from GitHub. The Git history still retains it.",
        inputSchema: z.object({
        slug: z.string().min(1).describe("Post slug to delete."),
      }),
      },
      async ({ slug }) => {
        mcpLog("delete_post", "write", { slug });
        const safeSlug = sanitizeSlug(slug);
        const path = `content/posts/${safeSlug}.mdx`;

        const sha = await deleteFile(
          path,
          `[mcp] post: delete "${safeSlug}"`,
        );

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                { success: true, slug: safeSlug, deleted: true, sha },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    // =======================================================================
    // CATEGORY 2: Blog Fodder & Editorial
    // =======================================================================

    server.registerTool(
      "list_fodder",
      {
        description: "List all blog-drafts/ fodder files (active and archived) with their " +
        "consumption status — which posts reference each fodder file in their sources field.",
        inputSchema: z.object({}),
      },
      async () => {
        mcpLog("list_fodder", "read");

        // Get active fodder
        const active = await listDirectory("blog-drafts");
        const archived = await listDirectory("blog-drafts/archived");

        // Get all posts to check sources references
        const postsDir = await listDirectory("content/posts");
        const sourceMap: Record<string, string[]> = {};

        if (postsDir) {
          for (const file of postsDir.filter((e) =>
            e.name.endsWith(".mdx"),
          )) {
            const raw = await readFile(file.path);
            if (!raw) continue;
            const { data } = matter(raw);
            if (Array.isArray(data.sources)) {
              for (const src of data.sources) {
                if (!sourceMap[src]) sourceMap[src] = [];
                sourceMap[src].push(file.name.replace(/\.mdx$/, ""));
              }
            }
          }
        }

        const activeFiles = (active || [])
          .filter(
            (e) =>
              e.type === "file" &&
              e.name.endsWith(".md") &&
              e.name !== "README.md",
          )
          .map((e) => ({
            name: e.name,
            size: e.size,
            consumed: !!sourceMap[e.name],
            referencedBy: sourceMap[e.name] || [],
          }));

        const archivedFiles = (archived || [])
          .filter((e) => e.type === "file" && e.name.endsWith(".md"))
          .map((e) => ({
            name: e.name,
            size: e.size,
            consumed: true,
            referencedBy: sourceMap[e.name] || [],
          }));

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  active: { count: activeFiles.length, files: activeFiles },
                  archived: {
                    count: archivedFiles.length,
                    files: archivedFiles,
                  },
                },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    server.registerTool(
      "get_fodder",
      {
        description: "Read the full content of a blog fodder file from blog-drafts/.",
        inputSchema: z.object({
        filename: z
          .string()
          .min(1)
          .describe(
            "Fodder filename (e.g. 'blog-fodder-topic-date.md'). Looked up in blog-drafts/ first, then blog-drafts/archived/.",
          ),
      }),
      },
      async ({ filename }) => {
        mcpLog("get_fodder", "read", { filename });

        // Sanitize — prevent path traversal
        const safeName = filename.replace(/[/\\]/g, "").replace(/\.\./g, "");

        let raw = await readFile(`blog-drafts/${safeName}`);
        if (!raw) {
          raw = await readFile(`blog-drafts/archived/${safeName}`);
        }

        if (!raw) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: "not_found",
                  filename: safeName,
                }),
              },
            ],
            isError: true,
          };
        }

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                { filename: safeName, content: raw },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    server.registerTool(
      "get_todo",
      {
        description: "Read the current content/TODO.md editorial calendar and task list.",
        inputSchema: z.object({}),
      },
      async () => {
        mcpLog("get_todo", "read");
        const raw = await readFile("content/TODO.md");
        if (!raw) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: "TODO.md not found" }),
              },
            ],
            isError: true,
          };
        }
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ content: raw }, null, 2),
            },
          ],
        };
      }
    );

    server.registerTool(
      "update_todo",
      {
        description: "Update the content/TODO.md file. Replaces the entire file content. " +
        "Read it first with get_todo, make changes, then write back.",
        inputSchema: z.object({
        content: z
          .string()
          .min(1)
          .describe("Full replacement content for TODO.md."),
      }),
      },
      async ({ content }) => {
        mcpLog("update_todo", "write");
        const sha = await commitFile(
          "content/TODO.md",
          content,
          "[mcp] chore: update TODO.md",
        );
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ success: true, sha }, null, 2),
            },
          ],
        };
      }
    );

    // =======================================================================
    // CATEGORY 3: Analytics
    // =======================================================================

    server.registerTool(
      "analytics_summary",
      {
        description: "Get a 30-day analytics summary: daily view counts, total views, and today's top 10 pages.",
        inputSchema: z.object({
        tz: z
          .string()
          .default("America/Los_Angeles")
          .describe("IANA timezone for date calculation (default: America/Los_Angeles)."),
      }),
      },
      async ({ tz }) => {
        mcpLog("analytics_summary", "read", { tz });
        const redis = getRedis();
        if (!redis) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: "redis_not_configured",
                  hint: "Set KV_REST_API_URL and KV_REST_API_TOKEN.",
                }),
              },
            ],
            isError: true,
          };
        }

        const summary = await getAnalyticsSummary(redis, tz);

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                summary,
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    // =======================================================================
    // CATEGORY 4: Deployment & Syndication
    // =======================================================================

    server.registerTool(
      "trigger_deploy",
      {
        description: "Trigger a Vercel deployment by hitting the deploy hook. " +
        "Only use to force a rebuild; published content changes deploy automatically.",
        inputSchema: z.object({}),
      },
      async () => {
        mcpLog("trigger_deploy", "action");
        const result = await triggerDeploy();
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(result, null, 2),
            },
          ],
          ...(result.error ? { isError: true } : {}),
        };
      }
    );

    server.registerTool(
      "syndicate_post",
      {
        description: "Cross-post a published post to Dev.to. Returns the Dev.to URL. " +
        "Updates the post frontmatter with the devtoUrl.",
        inputSchema: z.object({
        slug: z
          .string()
          .min(1)
          .describe("Slug of the published post to syndicate."),
      }),
      },
      async ({ slug }) => {
        mcpLog("syndicate_post", "action", { slug });
        const safeSlug = sanitizeSlug(slug);

        const apiKey = process.env.DEVTO_API_KEY;
        if (!apiKey) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: "devto_not_configured",
                  hint: "Set DEVTO_API_KEY environment variable.",
                }),
              },
            ],
            isError: true,
          };
        }

        const raw = await readFile(`content/posts/${safeSlug}.mdx`);
        if (!raw) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: "not_found", slug: safeSlug }),
              },
            ],
            isError: true,
          };
        }

        const { data: meta, content } = matter(raw);

        if (meta.devtoUrl) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: "already_syndicated",
                  slug: safeSlug,
                  devtoUrl: meta.devtoUrl,
                }),
              },
            ],
            isError: true,
          };
        }

        const devtoRes = await fetch("https://dev.to/api/articles", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "api-key": apiKey,
          },
          body: JSON.stringify({
            article: {
              title: meta.title,
              body_markdown: appendProductionMarkdown(content, meta.production),
              canonical_url: `https://vibescoder.dev/posts/${safeSlug}`,
              tags: (meta.tags || [])
                .slice(0, 4)
                .map((t: string) =>
                  t.replace(/[^a-z0-9]/gi, "").toLowerCase(),
                ),
              published: true,
              description: meta.description || "",
            },
          }),
        });

        if (!devtoRes.ok) {
          const err = await devtoRes.text();
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: "devto_api_error",
                  status: devtoRes.status,
                  detail: err,
                }),
              },
            ],
            isError: true,
          };
        }

        const devtoData = await devtoRes.json();
        const devtoUrl = devtoData.url;

        if (devtoUrl) {
          // Re-read and merge: the article is already live on Dev.to,
          // so recording the URL must not clobber a concurrent edit.
          await updateFile(
            `content/posts/${safeSlug}.mdx`,
            `[mcp] syndicate: add Dev.to URL to "${meta.title}"`,
            (currentRaw) => {
              const reparsed = matter(currentRaw);
              return matter.stringify(reparsed.content, {
                ...reparsed.data,
                devtoUrl,
              });
            },
          );
        }

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  success: true,
                  slug: safeSlug,
                  devtoUrl,
                  devtoId: devtoData.id,
                },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    // =======================================================================
    // CATEGORY 5: Diagnostics
    // =======================================================================

    server.registerTool(
      "site_health",
      {
        description: "Check the health of vibescoder.dev by fetching key endpoints and " +
        "reporting HTTP status codes and response times.",
        inputSchema: z.object({}),
      },
      async () => {
        mcpLog("site_health", "read");
        const baseUrl = process.env.APP_BASE_URL || "https://vibescoder.dev";
        const endpoints = [
          "/",
          "/feed.xml",
          "/llms.txt",
          "/sitemap.xml",
          "/llms-full.txt",
        ];

        const results = await Promise.all(
          endpoints.map(async (path) => {
            const url = `${baseUrl}${path}`;
            const start = Date.now();
            try {
              const res = await fetch(url, {
                method: "GET",
                redirect: "follow",
                signal: AbortSignal.timeout(10_000),
              });
              return {
                path,
                status: res.status,
                ok: res.ok,
                ms: Date.now() - start,
              };
            } catch (err) {
              return {
                path,
                status: 0,
                ok: false,
                ms: Date.now() - start,
                error:
                  err instanceof Error ? err.message : "fetch_failed",
              };
            }
          }),
        );

        const allOk = results.every((r) => r.ok);

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                { healthy: allOk, baseUrl, endpoints: results },
                null,
                2,
              ),
            },
          ],
        };
      }
    );

    server.registerTool(
      "get_settings",
      {
        description: "Read settings.json from the content repo (contains AI writing style config).",
        inputSchema: z.object({}),
      },
      async () => {
        mcpLog("get_settings", "read");
        const raw = await readFile("content/settings.json");
        if (!raw) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  stylePrompt:
                    "Transform this transcript into a well-structured blog post with MDX frontmatter.",
                }),
              },
            ],
          };
        }

        try {
          const settings = JSON.parse(raw);
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(settings, null, 2),
              },
            ],
          };
        } catch {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  error: "invalid_json",
                  raw,
                }),
              },
            ],
            isError: true,
          };
        }
      }
    );
  },
  MCP_OPTIONS,
);

// ---------------------------------------------------------------------------
// Auth wrapper
// ---------------------------------------------------------------------------
const authed = withMcpAuth(
  async (req) => {
    const invalid = await validateMcpRequest(req);
    return invalid ?? handler(req);
  },
  async (_req, bearerToken) => {
    if (!isValidApiToken(bearerToken ?? null)) return undefined;
    return {
      token: "redacted",
      clientId: "vibescoder-mcp",
      scopes: [
        "content:read",
        "content:write",
        "analytics:read",
        "deploy:run",
        "syndicate:run",
      ],
    };
  },
  { required: true },
);

// ---------------------------------------------------------------------------
// Guards: rate limiting + CORS
// ---------------------------------------------------------------------------
async function withGuards(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }

  const limited = await checkRateLimit(req);
  if (limited) {
    const headers = new Headers(limited.headers);
    for (const [k, v] of Object.entries(corsHeaders(req))) headers.set(k, v);
    return new Response(limited.body, { status: 429, headers });
  }

  const res = await authed(req);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(corsHeaders(req))) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

export {
  withGuards as GET,
  withGuards as POST,
  withGuards as DELETE,
  withGuards as OPTIONS,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
async function triggerDeploy(): Promise<Record<string, unknown>> {
  const hook = process.env.VERCEL_DEPLOY_HOOK;
  if (!hook) {
    return {
      error: "deploy_hook_not_configured",
      hint: "Set VERCEL_DEPLOY_HOOK environment variable.",
    };
  }

  try {
    const res = await fetch(hook, { method: "POST" });
    if (!res.ok) {
      const body = await res.text();
      return { error: "deploy_hook_failed", status: res.status, body };
    }
    const data = await res.json();
    return { triggered: true, ...data };
  } catch (err) {
    return {
      error: "deploy_hook_error",
      message: err instanceof Error ? err.message : "unknown",
    };
  }
}
