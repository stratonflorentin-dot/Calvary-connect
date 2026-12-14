import { NextResponse } from 'next/server';
import { AiRequestAuthError, authenticateAiRequest } from '@/lib/ai-request-auth';

export const runtime = 'nodejs';

// Speech to text for the company AI, using Whisper on Groq (free tier,
// same GROQ_API_KEY as the chat). The browser records a short clip and sends
// it here; the text comes back and is asked as a normal question.
const MAX_BYTES = 8 * 1024 * 1024; // ~ several minutes of compressed speech

export async function POST(req: Request) {
    const key = process.env.GROQ_API_KEY;
    if (!key) return NextResponse.json({ error: 'Voice input needs GROQ_API_KEY.' }, { status: 503 });

    try {
        await authenticateAiRequest(req);
    } catch (err: any) {
        const status = err instanceof AiRequestAuthError ? err.status : 401;
        return NextResponse.json({ error: err?.message || 'Sign in to use voice.' }, { status });
    }

    let form: FormData;
    try {
        form = await req.formData();
    } catch {
        return NextResponse.json({ error: 'Send the recording as form data.' }, { status: 400 });
    }
    const audio = form.get('audio');
    if (!(audio instanceof Blob) || audio.size === 0) {
        return NextResponse.json({ error: 'No recording received.' }, { status: 400 });
    }
    if (audio.size > MAX_BYTES) {
        return NextResponse.json({ error: 'That recording is too long. Keep questions under a couple of minutes.' }, { status: 413 });
    }
    const lang = String(form.get('lang') || '').toLowerCase();

    const out = new FormData();
    const type = audio.type || 'audio/webm';
    const ext = type.includes('mp4') ? 'mp4' : type.includes('ogg') ? 'ogg' : type.includes('wav') ? 'wav' : 'webm';
    out.append('file', audio, `question.${ext}`);
    out.append('model', process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo');
    out.append('response_format', 'json');
    out.append('temperature', '0');
    if (lang === 'en' || lang === 'sw') out.append('language', lang);
    // A hint with company words improves spelling of names and places.
    out.append('prompt', 'Calvary Connect, trip, truck, trailer, Dar es Salaam, Lusaka, Kigali, Lubumbashi, Tunduma, invoice, cash request, leave, safari, lori.');

    try {
        const resp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}` },
            body: out,
            signal: AbortSignal.timeout(60_000),
        });
        const raw = await resp.text();
        if (!resp.ok) {
            console.error('Whisper transcription failed:', resp.status, raw.slice(0, 300));
            return NextResponse.json({ error: resp.status === 429 ? 'Voice is busy, try again in a moment.' : 'Could not understand the recording.' }, { status: 502 });
        }
        const text = String(JSON.parse(raw)?.text || '').trim();
        if (!text) return NextResponse.json({ error: "I didn't catch that. Try again a bit closer to the mic." }, { status: 422 });
        return NextResponse.json({ text });
    } catch (err: any) {
        console.error('Transcribe route error:', err);
        return NextResponse.json({ error: 'Voice service error' }, { status: 502 });
    }
}
