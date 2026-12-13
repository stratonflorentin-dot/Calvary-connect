"use client";

import { useState } from "react";
import { Check, Copy, MessageCircle } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

/**
 * The client's private tracking code for a trip (created by migration 152) with
 * one-tap Copy and WhatsApp share. The link opens the public website's tracking
 * section, which shows the truck's approximate position only while the cargo is
 * loading or on the road, and stops showing it once delivered.
 */

const WEBSITE = process.env.NEXT_PUBLIC_WEBSITE_URL ?? "https://calvary.co.tz";

export function trackingLink(code: string) {
  return `${WEBSITE}/?track=${encodeURIComponent(code)}`;
}

interface Props {
  trip: { tracking_code?: string | null; client?: string | null; origin?: string | null; destination?: string | null; status?: string | null };
  phone?: string | null;
  compact?: boolean;
  className?: string;
}

export function ClientTrackingLink({ trip, phone, compact, className }: Props) {
  const [copied, setCopied] = useState(false);
  const code = trip.tracking_code;
  if (!code) return null;

  const status = String(trip.status ?? "").toLowerCase();
  const finished = ["delivered", "completed", "cancelled"].includes(status);
  const link = trackingLink(code);
  const greeting = trip.client ? `Hello ${trip.client},` : "Hello,";
  const message =
    `${greeting} your cargo${trip.origin && trip.destination ? ` from ${trip.origin} to ${trip.destination}` : ""} is with Calvary Transport.\n\n` +
    `Follow it live here: ${link}\nTracking code: ${code}\n\nQuestions? Call +255 713 459 686.`;
  const wa = `https://wa.me/${phone ? phone.replace(/[^\d]/g, "").replace(/^0/, "255") : ""}?text=${encodeURIComponent(message)}`;

  async function copy(e: React.MouseEvent) {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      toast({ title: "Tracking link copied", description: link });
    } catch {
      toast({ title: "Copy failed", description: code, variant: "destructive" });
    }
  }

  return (
    <div className={cn("flex items-center gap-1", className)} onClick={(e) => e.stopPropagation()}>
      <span
        title={finished ? "Trip finished: the link shows status only" : "Client tracking code"}
        className={cn("rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wide",
          finished ? "border-border text-muted-foreground" : "border-primary/30 bg-primary/5 text-primary")}
      >
        {code}
      </span>
      <button type="button" onClick={copy} aria-label="Copy client tracking link"
        className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
        {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
      {!finished && (
        <a href={wa} target="_blank" rel="noopener noreferrer" aria-label="Send tracking link on WhatsApp"
          className="rounded-md p-1 text-[#25d366] transition-colors hover:bg-[#25d366]/10">
          <MessageCircle className="h-3.5 w-3.5" />
        </a>
      )}
      {!compact && <span className="ml-1 text-[11px] text-muted-foreground">{finished ? "Status only" : "Send to client"}</span>}
    </div>
  );
}
