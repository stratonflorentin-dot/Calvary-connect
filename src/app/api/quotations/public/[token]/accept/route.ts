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

    const { data: quotation, error: findErr } = await admin
      .from("quotations")
      .select("*")
      .eq("public_token", token)
      .maybeSingle();
    if (findErr) throw findErr;
    if (!quotation) return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    if (!["sent", "viewed"].includes(quotation.status)) {
      return NextResponse.json({ error: `This quotation is already ${quotation.status} and can't be accepted.` }, { status: 409 });
    }
    // A quote past its "valid until" date can't be accepted at the old price.
    if (quotation.valid_until && String(quotation.valid_until).slice(0, 10) < new Date().toISOString().slice(0, 10)) {
      return NextResponse.json(
        { error: "This quotation has expired. Please contact us for an updated quote." },
        { status: 410 },
      );
    }

    // Only the first of two clicks wins: the update is conditional on the
    // status still being open, so a double submit can't make two shipments.
    const { data: updated, error } = await admin
      .from("quotations")
      .update({ status: "accepted", accepted_at: new Date().toISOString() })
      .eq("id", quotation.id)
      .in("status", ["sent", "viewed"])
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!updated) {
      return NextResponse.json({ error: "This quotation was just accepted." }, { status: 409 });
    }

    // Accepted quotation converts 1:1 into a Shipment, inheriting client/
    // route/currency/total — the one automatic trigger point in the whole
    // pipeline the spec asks for. Only fires if this quotation hasn't
    // already produced one (re-accepting after a page refresh, etc.).
    let shipment: any = null;
    if (!quotation.shipment_id) {
      const { data: shipmentNumber } = await admin.rpc("next_doc_number", { p_type: "shipment" });
      const { data: newShipment, error: shipErr } = await admin
        .from("shipments")
        .insert({
          shipment_number: shipmentNumber || `SH-${Date.now().toString().slice(-6)}`,
          quotation_id: quotation.id,
          customer_id: quotation.customer_id,
          origin_city: quotation.origin,
          destination_city: quotation.destination,
          quoted_amount: quotation.total_amount,
          currency: quotation.currency,
          status: "created",
          created_by: quotation.created_by,
        })
        .select()
        .single();
      if (shipErr) {
        // The quotation is genuinely accepted either way — surface the
        // shipment-creation failure but don't fail the customer's accept.
        console.error("Shipment auto-create failed:", shipErr);
      } else {
        shipment = newShipment;
        await admin.from("quotations").update({ shipment_id: shipment.id }).eq("id", quotation.id);
      }
    }

    return NextResponse.json({ quotation: updated, shipment });
  } catch (error: any) {
    console.error("POST /api/quotations/public/[token]/accept error:", error);
    return NextResponse.json({ error: "Something went wrong. Please try again, or contact us." }, { status: 500 });
  }
}
