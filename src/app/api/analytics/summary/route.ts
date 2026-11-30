import { getAnalyticsSummary } from "@/lib/analytics";
import { NextRequest, NextResponse } from "next/server";
import { Redis } from "@upstash/redis";
import { requireAdmin } from "@/lib/require-admin";

function getRedis() {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return new Redis({ url, token });
}

export async function GET(request: NextRequest) {
  const unauthorized = await requireAdmin();
  if (unauthorized) return unauthorized;

  try {
    const redis = getRedis();
    if (!redis) {
      return NextResponse.json({
        configured: false,
        message:
          "Redis not configured. Add KV_REST_API_URL and KV_REST_API_TOKEN environment variables.",
      });
    }

    // Accept an optional `tz` query param (IANA timezone string).
    // Use it to determine "today" in the viewer's local timezone so we
    // never show a date that hasn't arrived yet for the viewer.
    const tz = request.nextUrl.searchParams.get("tz") || "UTC";
    const summary = await getAnalyticsSummary(redis, tz);

    return NextResponse.json({
      configured: true,
      ...summary,
    });
  } catch (error) {
    console.error("Analytics summary error:", error);
    return NextResponse.json(
      { error: "Failed to fetch analytics" },
      { status: 500 },
    );
  }
}
