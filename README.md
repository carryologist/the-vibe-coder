# Vibes Coder

A voice-first, AI-powered personal blog. Talk into your phone, and a blog post comes out the other side — written by Claude, committed to GitHub, deployed on Vercel. No local IDE required.

**Live at [vibescoder.dev](https://vibescoder.dev)**

## How It Works

1. **Record** — Speak your thoughts on the admin page (Web Speech API transcription)
2. **Generate** — Claude transforms the transcript + optional artifacts into a polished MDX post
3. **Publish** — One click commits to GitHub; Vercel auto-deploys in seconds

The entire site is developed inside [Coder](https://coder.com) cloud workspaces.

## Tech Stack

| Layer | Technology |
|-------|------------|
| Framework | Next.js 16 (App Router, React 19) |
| Styling | Tailwind CSS v4 |
| Content | MDX with data-only YAML frontmatter |
| Syntax Highlighting | rehype-pretty-code + Shiki |
| AI Generation | Anthropic Claude |
| Content Storage | GitHub API (commits MDX + images directly) |
| Analytics | Vercel Web Analytics + Upstash Redis (custom view counts) |
| Comments | Giscus (GitHub Discussions) |
| Auth | JWT sessions with timing-safe password comparison |
| Deployment | Vercel |

## Project Structure

```
src/
├── app/
│   ├── admin/           # Admin dashboard, recording, editing
│   ├── api/             # REST endpoints (posts, auth, analytics, generation)
│   ├── posts/[slug]/    # Blog post pages
│   ├── tags/[tag]/      # Tag-filtered post lists
│   ├── about/           # About page
│   └── feed.xml/        # RSS feed
├── components/
│   ├── admin/           # Admin-only UI (recorder, editor, dashboard)
│   └── *.tsx            # Public components (cards, tags, theme, etc.)
└── lib/                 # Auth, posts, GitHub API, Claude SDK, types
content/
├── posts/               # MDX blog posts
├── settings.json        # Configurable style prompt for AI generation
└── TODO.md              # Development punchlist
```

## Development

```bash
cp .env.example .env.local   # Fill in your keys
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

See [`.env.example`](.env.example) for required environment variables.

## Writing Posts

### Via Admin UI (voice)
Navigate to `/admin`, authenticate, and use the recording workflow.

### Via file
Create a `.mdx` file in `content/posts/`:

```mdx
---
title: "Your Post Title"
date: "2026-04-18"
description: "A short description for previews and SEO."
tags: ["tag1", "tag2"]
published: true
---

Your content here. Supports full MDX — React components, code blocks, etc.
```

## MCP Server

The site exposes an [MCP](https://modelcontextprotocol.io) server at `/api/mcp/mcp` with 16 tools for programmatic content management, analytics, deployment, and diagnostics. Designed for use with Claude (via Coder Agents), Cursor, Codex, or any MCP-compatible client.

### Tools

| Category | Tools |
|----------|-------|
| Content | `list_posts`, `get_post`, `create_post`, `update_post`, `publish_post`, `unpublish_post`, `delete_post` |
| Editorial | `list_fodder`, `get_fodder`, `get_todo`, [guarded legacy `update_todo`](docs/mcp-todo.md) |
| Analytics | `analytics_summary` |
| Deploy & Syndication | `trigger_deploy`, `syndicate_post` |
| Diagnostics | `site_health`, `get_settings` |

### Connection

Requires a bearer token (`MCP_API_TOKEN` env var). Example client config:

```json
{
  "vibescoder": {
    "command": "npx",
    "args": [
      "mcp-remote",
      "https://vibescoder.dev/api/mcp/mcp",
      "--header",
      "Authorization: Bearer <your-token>"
    ]
  }
}
```

## Deployment

Connected to Vercel for automatic deployments on push to `main`.

### Security boundaries for content and agents

All server-side frontmatter parsing uses `src/lib/safe-matter.ts`. It accepts
plain `---` YAML mappings, rejects alternate language headers and unsupported
tags, and bounds frontmatter size and aliases. It does not evaluate JavaScript.
Keep this parser on generation, attribution, API, MCP, and build-time paths.

The MCP endpoint retains all 16 tools and accepts legacy Streamable HTTP clients.
It uses the patched SDK v2 with at most 10,000 tool-input elements. Authenticated
POSTs additionally have a 1 MiB body limit, a 10,000-element envelope limit, and a
64-level nesting limit; JSON-RPC batches and compressed bodies are rejected.
Session-specific GET/DELETE and the old SSE transport are not supported. The
configured endpoint remains `/api/mcp/mcp`; unauthenticated access is rejected.

Agent launch defaults to disabled (`CODER_AGENT_LAUNCH_ENABLED` must equal
`true`). Before enabling it, follow `docker/SECURITY.md` in `coder-templates`:
verify the hardened running template, a non-admin automation identity that can
access only the approved template/workspaces and blog repositories, no personal
SSH/user secrets, reviewed PRs, and provisioner-enforced egress restrictions.
Do not enable it just because a prompt asks the agent to use a safer template.
Existing workspaces require rebuilding; source changes do not update them.

## License

Private repository. All rights reserved.

### Post production attribution

New posts can carry optional `production` YAML frontmatter. It contains `work`
entries (`harness`, optional `models`, `equipment`, `runtime`) and `editorial`
entries (`role`: `draft` / `edit` / `publish`, `harness`, optional `models`).
Models and equipment are arrays of plain strings. The content repository's
`AGENTS.md` contains a complete example and authoring rules.

The public article and admin preview render a shared “Behind this post” footer;
RSS, syndication RSS, and all Dev.to export paths append the same attribution.
Absent, empty, or malformed legacy metadata renders no footer. Admin raw saves
and MCP inputs validate the structure. Blank form rows are allowed while editing
and are hidden unless their harness is filled in.

The admin post editor provides structured fields backed by the same MDX YAML.
MCP `create_post` accepts `production`; `update_post` replaces it when supplied,
preserves it when omitted, and clears it with `null`. Generation records the
application's configured model in code and preserves existing attribution during
regeneration; existing posts without metadata are not retrofitted. External agents
must supply their own known model/hardware details. Never infer attribution from
what a post discusses. New-post readiness reminders are advisory, not blockers.

### Public delivery and editorial updates

The homepage refreshes hourly using a build-generated public post index and hourly
view/comment counts, sends only card metadata,
and renders the first 24 cards with a client-side “Show more” control. Filter URLs
use the browser history API without fetching a new server component payload.
Authentication, revocation, and rate limits remain uncached.

Authenticated draft listings and previews read current GitHub content. Listings
compare blob SHAs with the deployment snapshot and fetch only changed files, with
bounded concurrency. Draft-only edits therefore do not require a public build.
The content repository owns automatic publication deployments; MCP publication
operations no longer send an additional deploy hook. Scheduled publishing retains
its explicit hook because commits using GitHub Actions' own token do not trigger
other workflows. The manual MCP deploy tool remains available for recovery.

The build losslessly recompresses PNG assets only when the result is smaller and
prepares small JPEG backgrounds for social cards. Original image URLs and pixels
are preserved. Runtime traces exclude the original public image tree; social-card
functions include only the generated backgrounds. Full-text search remains lazy
and CDN-served. The blog's own charts and popularity ranking provide analytics;
the separate Vercel Web Analytics beacon has been removed.

Feeds (`/feed.xml`, `/syndicate.xml`), `/llms-full.txt`, the feed stylesheet,
and published `/posts/<slug>/raw` responses are prerendered during the build.
Syndication is an optional static export for occasional imports; requesting it
no longer converts posts at runtime. Public content updates when a publication
or manual deployment completes. Unknown raw slugs return 404. The proxy only
negotiates Markdown for explicit Markdown/CLI candidates; ordinary HTML readers,
social cards and direct raw requests bypass it. Admin/API protection is unchanged.

`npm run test:runtime-efficiency` checks proxy matching, representation selection,
auth protection and the generated public index. Run the production build to verify
that the public resource routes are static and the homepage revalidates hourly.
