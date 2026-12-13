import { redirect } from "next/navigation";

/**
 * Client tracking lives on the public website (public/site, #track section),
 * which looks codes up through /api/public/track. This route only keeps old
 * and printed links working: /track?code=CAL-XXXX-XXXX → /site?track=…#track.
 */
export default async function TrackRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const raw = params.code ?? params.track ?? params.q;
  const code = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  redirect(code ? `/site?track=${encodeURIComponent(code)}#track` : "/site#track");
}
