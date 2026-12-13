import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { allow, corsHeaders, hostOnly, visitorId } from "@/lib/public-site";

/**
 * Public website → Calvary Connect booking request.
 *
 * Called by the quote form on the public website. Validates, rate limits and
 * saves to website_booking_requests with the service-role client (the table has
 * no anon INSERT policy). A database trigger then notifies sales/operations and
 * Supabase Realtime pushes the row into the /website inbox.
 */

const text = (max: number) => z.string().trim().max(max);

const Body = z.object({
  cargo_type: text(80).min(2),
  origin: text(120).min(2),
  destination: text(120).min(2),
  weight_or_size: text(120).optional().default(""),
  ready_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("")),
  contact_name: text(120).min(2),
  contact_phone: text(40).optional().default(""),
  contact_email: z.string().trim().email().max(160).optional().or(z.literal("")),
  notes: text(2000).optional().default(""),
  source_page: text(200).optional(),
  website: z.string().max(0).optional(), // honeypot: real people never fill this
});

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request) });
}

export async function POST(request: NextRequest) {
  const headers = corsHeaders(request);

  if (!allow("booking", request, 5, 10 * 60_000)) {
    return NextResponse.json(
      { ok: false, error: "Too many requests from this connection. Please call or WhatsApp us instead." },
      { status: 429, headers: { ...headers, "Retry-After": "600" } },
    );
  }

  let parsed;
  try {
    parsed = Body.safeParse(await request.json());
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400, headers });
  }
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "Please check the form.", fields: parsed.error.flatten().fieldErrors },
      { status: 422, headers },
    );
  }

  const b = parsed.data;
  if (b.website) {
    // Bot filled the hidden field: answer like a success so it learns nothing.
    return NextResponse.json({ ok: true, reference: "WEB-RECEIVED" }, { headers });
  }
  if (!b.contact_phone && !b.contact_email) {
    return NextResponse.json(
      { ok: false, error: "Add a phone number or email so we can reach you.", fields: { contact_phone: ["Required"] } },
      { status: 422, headers },
    );
  }

  try {
    const { data, error } = await supabaseAdmin()
      .from("website_booking_requests")
      .insert({
        cargo_type: b.cargo_type,
        origin: b.origin,
        destination: b.destination,
        weight_or_size: b.weight_or_size || null,
        ready_date: b.ready_date || null,
        contact_name: b.contact_name,
        contact_phone: b.contact_phone || null,
        contact_email: b.contact_email || null,
        notes: b.notes || null,
        source_page: b.source_page ?? null,
        referrer: hostOnly(request.headers.get("referer")),
        visitor_id: visitorId(request),
      })
      .select("request_number")
      .single();

    if (error) throw error;
    return NextResponse.json({ ok: true, reference: data.request_number }, { status: 201, headers });
  } catch (error) {
    console.error("[website booking-request] insert failed", error);
    return NextResponse.json(
      { ok: false, error: "We couldn't save your request right now. Please WhatsApp or call us." },
      { status: 503, headers },
    );
  }
}
