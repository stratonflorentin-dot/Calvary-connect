import { createHash } from "crypto";
import type { NextRequest } from "next/server";

/**
 * Helpers for the public website routes (/api/public/*).
 *
 * The website is served from this same deployment (public/site), so calls are
 * same-origin. If the site is ever hosted on another domain, add that origin to
 * WEBSITE_ORIGINS (comma separated) and the routes will answer CORS for it.
 */

export function clientIp(request: NextRequest): string {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-real-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

/** Anonymous visitor id: hash of IP + user agent + today's date + a server salt.
 *  It rotates every day and cannot be turned back into an IP address. */
export function visitorId(request: NextRequest): string {
  const day = new Date().toISOString().slice(0, 10);
  const salt = process.env.WEBSITE_ANALYTICS_SALT || process.env.SUPABASE_SERVICE_ROLE_KEY || "calvary";
  return createHash("sha256")
    .update(`${clientIp(request)}|${request.headers.get("user-agent") ?? ""}|${day}|${salt}`)
    .digest("hex")
    .slice(0, 24);
}

export function deviceFrom(request: NextRequest): "mobile" | "tablet" | "desktop" {
  const ua = (request.headers.get("user-agent") ?? "").toLowerCase();
  if (/ipad|tablet|(android(?!.*mobile))/.test(ua)) return "tablet";
  if (/mobi|iphone|android/.test(ua)) return "mobile";
  return "desktop";
}

export function countryFrom(request: NextRequest): string | null {
  const c = request.headers.get("x-vercel-ip-country") || request.headers.get("cf-ipcountry");
  return c && /^[A-Z]{2}$/.test(c) ? c : null;
}

export function isBot(request: NextRequest): boolean {
  return /bot|crawl|spider|slurp|preview|monitor|headless|lighthouse/i.test(request.headers.get("user-agent") ?? "");
}

/** Small per-route sliding window, kept apart from the staff API limiter so
 *  page-view pings can never use up a visitor's booking-request allowance. */
const buckets = new Map<string, number[]>();
export function allow(bucket: string, request: NextRequest, max: number, windowMs: number): boolean {
  const key = `${bucket}:${clientIp(request)}`;
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => t > now - windowMs);
  if (hits.length >= max) {
    buckets.set(key, hits);
    return false;
  }
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (!v.some((t) => t > now - windowMs)) buckets.delete(k);
  }
  return true;
}

export function corsHeaders(request: NextRequest): Record<string, string> {
  const origin = request.headers.get("origin");
  const allowed = (process.env.WEBSITE_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    Vary: "Origin",
  };
}

export function hostOnly(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "").slice(0, 120) || null;
  } catch {
    return null;
  }
}
