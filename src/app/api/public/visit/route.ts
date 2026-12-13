import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { allow, corsHeaders, countryFrom, deviceFrom, hostOnly, isBot, visitorId } from "@/lib/public-site";

/**
 * Anonymous website analytics beacon. No cookies, no IP stored: the visitor id
 * is a one-way hash that changes every day. Always answers 204 so a failure
 * here can never affect the website.
 */

const Body = z.object({
  event: z.enum(["view", "ping", "section", "cta"]),
  session: z.string().regex(/^[a-z0-9]{8,32}$/i),
  path: z.string().max(200).optional(),
  section: z.string().max(60).optional(),
  referrer: z.string().max(500).optional(),
  utm: z.string().max(60).optional(),
});

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request) });
}

export async function POST(request: NextRequest) {
  const done = new NextResponse(null, { status: 204, headers: corsHeaders(request) });
  if (isBot(request) || request.headers.get("dnt") === "1") return done;
  if (!allow("visit", request, 120, 60_000)) return done;

  let body: z.infer<typeof Body>;
  try {
    const raw = await request.text(); // sendBeacon posts text/plain
    const parsed = Body.safeParse(JSON.parse(raw));
    if (!parsed.success) return done;
    body = parsed.data;
  } catch {
    return done;
  }

  const ownHost = hostOnly(request.url);
  const ref = hostOnly(body.referrer);

  try {
    const { error } = await supabaseAdmin().from("website_visits").insert({
      visitor_id: visitorId(request),
      session_id: body.session,
      event: body.event,
      path: body.path || "/",
      section: body.section ?? null,
      referrer: ref && ref !== ownHost ? ref : null,
      utm_source: body.utm?.toLowerCase() ?? null,
      device: deviceFrom(request),
      country: countryFrom(request),
    });
    if (error) throw error;
  } catch (error) {
    console.error("[website visit] insert failed", error);
  }
  return done;
}
