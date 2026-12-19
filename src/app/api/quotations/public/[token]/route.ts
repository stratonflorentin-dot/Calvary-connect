import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { allow } from "@/lib/public-site";

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * No auth at all — the token itself (an unguessable uuid) is the
 * credential, same model as any "view this invoice" email link. Uses the
 * admin client because there is no user session to evaluate quotations'
 * normal RLS against.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  // Public link: limit lookups per visitor, and answer "not found" for
  // anything that isn't a token, instead of a database error.
  if (!allow("quotation-public", request, 30, 60_000)) {
    return NextResponse.json({ error: "Too many requests. Please wait a minute and try again." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  try {
    const { token } = await params;
    if (!TOKEN.test(token)) return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    const admin = supabaseAdmin();

    const { data: quotation, error } = await admin
      .from("quotations")
      .select("*, customer:customer_id(company_name, contact_person, email, phone, vrn, tax_id)")
      .eq("public_token", token)
      .maybeSingle();
    if (error) throw error;
    if (!quotation) return NextResponse.json({ error: "Quotation not found" }, { status: 404 });

    const { data: lines } = await admin
      .from("quotation_lines")
      .select("*")
      .eq("quotation_id", quotation.id)
      .order("line_number", { ascending: true });

    // First open transitions sent -> viewed; a repeat visit or an already
    // decided quotation (accepted/rejected/expired) leaves status alone.
    if (quotation.status === "sent") {
      const { data: updated } = await admin
        .from("quotations")
        .update({ status: "viewed", viewed_at: new Date().toISOString() })
        .eq("id", quotation.id)
        .select()
        .maybeSingle();
      if (updated) Object.assign(quotation, updated);
    }

    // A public visitor has no session, so it can't read company_settings
    // or exchange_rates directly (both require auth) — this route (admin
    // client) fetches them on its behalf instead.
    const { data: company } = await admin
      .from("company_settings")
      .select("company_name, tagline, vat_registration, tax_id, phone, email, address, bank_name, bank_account_name, bank_account_number_tzs, bank_account_number_usd, bank_branch_code, bank_swift_code, logo_url")
      .limit(1).maybeSingle();

    let fxRate: number | null = null;
    if (quotation.currency && quotation.currency !== "TZS") {
      const { data: rateRow } = await admin
        .from("exchange_rates")
        .select("rate")
        .eq("from_currency", quotation.currency)
        .eq("to_currency", "TZS")
        .lte("effective_date", new Date().toISOString().slice(0, 10))
        .order("effective_date", { ascending: false })
        .limit(1)
        .maybeSingle();
      fxRate = rateRow?.rate ?? null;
    }

    // The customer sees the quotation, never staff-only fields.
    const { internal_notes: _notes, created_by: _by, ...publicQuotation } = quotation as Record<string, unknown>;
    return NextResponse.json({ quotation: publicQuotation, lines: lines ?? [], company: company ?? {}, fxRate });
  } catch (error: any) {
    console.error("GET /api/quotations/public/[token] error:", error);
    return NextResponse.json({ error: "Could not load this quotation. Please try again." }, { status: 500 });
  }
}
