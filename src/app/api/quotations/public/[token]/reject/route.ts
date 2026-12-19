import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { allow } from "@/lib/public-site";

const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  // Public link: limit lookups per visitor, and answer "not found" for
  // anything that isn't a token, instead of a database error.
  if (!allow("quotation-public", request, 30, 60_000)) {
    return NextResponse.json({ error: "Too many requests. Please wait a minute and try again." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  try {
    const { token } = await params;
    if (!TOKEN.test(token)) return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    const admin = supabaseAdmin();
    const body = await request.json().catch(() => ({}));
    const reason: string | undefined = typeof body?.reason === "string" ? body.reason.trim().slice(0, 1000) : undefined;

    const { data: quotation, error: findErr } = await admin
      .from("quotations")
      .select("id, status")
      .eq("public_token", token)
      .maybeSingle();
    if (findErr) throw findErr;
    if (!quotation) return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    if (!["sent", "viewed"].includes(quotation.status)) {
      return NextResponse.json({ error: `This quotation is already ${quotation.status} and can't be rejected.` }, { status: 409 });
    }

    const { data: updated, error } = await admin
      .from("quotations")
      .update({ status: "rejected", rejected_at: new Date().toISOString(), rejected_reason: reason || null })
      .eq("id", quotation.id)
      .select()
      .maybeSingle();
    if (error) throw error;

    return NextResponse.json({ quotation: updated });
  } catch (error: any) {
    console.error("POST /api/quotations/public/[token]/reject error:", error);
    return NextResponse.json({ error: "Something went wrong. Please try again, or contact us." }, { status: 500 });
  }
}
