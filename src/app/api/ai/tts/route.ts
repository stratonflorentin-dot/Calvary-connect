import { NextResponse } from 'next/server';
import { AiRequestAuthError, authenticateAiRequest } from '@/lib/ai-request-auth';

export const runtime = 'nodejs';

// The company AI's voice. Free first:
//   1. Google Gemini TTS (free key from aistudio.google.com, GEMINI_API_KEY).
//      Natural voices, speaks English and Swahili.
//   2. Groq Orpheus (English, free tier, same GROQ_API_KEY). Needs the Groq
//      org admin to accept the model's terms once in console.groq.com.
//   3. If neither is available, this route answers 503 with
//      { fallback: "browser" } and the chat speaks with the device's own
//      built-in voice (free, works for Swahili where the device has it).
// ElevenLabs is paid, so it is used only when VOICE_PROVIDER=elevenlabs.
const ELEVEN_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM';
const GROQ_VOICE = process.env.GROQ_TTS_VOICE || 'hannah';
const GEMINI_VOICE = process.env.GEMINI_TTS_VOICE || 'Kore';
const GEMINI_MODELS = [...new Set([process.env.GEMINI_TTS_MODEL, 'gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'].filter(Boolean) as string[])];

/** Gemini TTS via the Interactions API. Returns WAV bytes, or null if unavailable. */
async function geminiSpeech(text: string, swahili: boolean): Promise<Buffer | null> {
    const key = process.env.GEMINI_API_KEY;
    if (!key) return null;
    for (const model of GEMINI_MODELS) {
        const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
            method: 'POST',
            headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model,
                input: [{
                    type: 'user_input',
                    content: [{
                        type: 'text',
                        text,
                        annotations: [{ type: 'speech_metadata', style: swahili ? 'calm, clear Tanzanian business assistant' : 'calm, clear and professional business assistant' }],
                    }],
                }],
                response_format: { type: 'audio' },
                generation_config: { speech_config: [{ voice: GEMINI_VOICE }] },
            }),
            signal: AbortSignal.timeout(45_000),
        }).catch((e) => { console.warn('Gemini voice request failed:', e?.message); return null; });
        if (!resp) continue;
        if (!resp.ok) {
            const detail = (await resp.text().catch(() => '')).slice(0, 300);
            console.warn(`Gemini voice ${model} unavailable:`, resp.status, detail);
            if ([400, 401, 403].includes(resp.status) && /key|permission|PERMISSION|API_KEY/i.test(detail)) return null; // bad key: other models fail too
            continue;
        }
        const json: any = await resp.json().catch(() => null);
        const audio = (json?.steps ?? [])
            .filter((s: any) => s?.type === 'model_output')
            .flatMap((s: any) => s?.content ?? [])
            .filter((c: any) => c?.type === 'audio' && c?.data)
            .pop();
        if (audio?.data) return Buffer.from(audio.data, 'base64');
    }
    return null;
}
const MAX_CHARS = 2500;

function looksSwahili(text: string) {
    const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
    const sw = new Set(['na', 'ya', 'wa', 'kwa', 'ni', 'za', 'katika', 'hii', 'hiyo', 'kuna', 'lori', 'safari', 'hatua', 'inayofuata', 'kiasi', 'malipo', 'gari', 'dereva', 'kwamba', 'pia']);
    const hits = words.filter((w) => sw.has(w)).length;
    return words.length > 0 && hits / words.length > 0.12;
}

const browserFallback = (reason: string) =>
    NextResponse.json({ error: reason, fallback: 'browser' }, { status: 503 });

export async function POST(req: Request) {
    // Require a valid session: these are metered APIs, not for anonymous use.
    try {
        await authenticateAiRequest(req);
    } catch (err: any) {
        const status = err instanceof AiRequestAuthError ? err.status : 401;
        return NextResponse.json({ error: err?.message || 'Sign in to use voice.' }, { status });
    }

    let text = '';
    let lang = '';
    try {
        const body = await req.json();
        text = String(body?.text || '');
        lang = String(body?.lang || '');
    } catch {
        return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }
    text = text.trim();
    if (!text) return NextResponse.json({ error: 'No text to speak' }, { status: 400 });

    // Strip markdown so the voice doesn't read symbols aloud.
    const spoken = text
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/^\|?\s*-{3,}.*$/gm, ' ')
        .replace(/[#*_`>|]/g, ' ')
        .replace(/\[(.*?)\]\(.*?\)/g, '$1')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_CHARS);

    try {
        // Paid voice, only when chosen on purpose.
        if (process.env.VOICE_PROVIDER === 'elevenlabs' && process.env.ELEVENLABS_API_KEY) {
            const resp = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVEN_VOICE_ID}`, {
                method: 'POST',
                headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
                body: JSON.stringify({ text: spoken, model_id: 'eleven_turbo_v2_5', voice_settings: { stability: 0.5, similarity_boost: 0.75 } }),
            });
            if (resp.ok && resp.body) {
                return new NextResponse(resp.body, { headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' } });
            }
            console.error('ElevenLabs TTS failed:', resp.status, (await resp.text().catch(() => '')).slice(0, 200));
        }

        const swahili = lang.startsWith('sw') || looksSwahili(spoken);

        // Free voice 1: Gemini (English and Swahili).
        const gemini = await geminiSpeech(spoken.slice(0, 1500), swahili);
        if (gemini) {
            return new NextResponse(new Uint8Array(gemini), { headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' } });
        }

        // Free voice 2: Groq Orpheus (English only).
        const groqKey = process.env.GROQ_API_KEY;
        if (!groqKey) return browserFallback('No server voice configured.');
        if (swahili) return browserFallback('Swahili uses the device voice.');

        const resp = await fetch('https://api.groq.com/openai/v1/audio/speech', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groqKey}` },
            body: JSON.stringify({
                model: process.env.GROQ_TTS_MODEL || 'canopylabs/orpheus-v1-english',
                voice: GROQ_VOICE,
                input: spoken.slice(0, 1200),
                response_format: 'wav',
            }),
            signal: AbortSignal.timeout(45_000),
        });
        if (!resp.ok || !resp.body) {
            const detail = (await resp.text().catch(() => '')).slice(0, 300);
            console.warn('Groq voice unavailable, using the device voice:', resp.status, detail);
            return browserFallback(/terms acceptance/i.test(detail) ? 'Groq voice needs its terms accepted in console.groq.com.' : 'Server voice unavailable.');
        }
        return new NextResponse(resp.body, { headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' } });
    } catch (err: any) {
        console.error('TTS route error:', err);
        return browserFallback('Voice service error.');
    }
}
