import { NextResponse } from 'next/server';
import { askCompanyBrain, cleanPages } from '@/lib/company-brain';
import { AiRequestAuthError, authenticateAiRequest } from '@/lib/ai-request-auth';

export async function POST(req: Request) {
    try {
        // Safely parse request body to avoid crashing on empty or invalid JSON
        const raw = await req.text();
        let body: any = {};
        if (raw && raw.trim().length > 0) {
            try {
                body = JSON.parse(raw);
            } catch (parseErr) {
                console.warn('Invalid JSON received in /api/ai/ask-company', parseErr);
                return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
            }
        }
        const { message } = body;
        if (typeof message !== 'string' || !message.trim()) {
            return NextResponse.json({ error: 'Enter a message for the AI analyst.' }, { status: 400 });
        }
        if (message.length > 8000) return NextResponse.json({ error: 'Message is too long. Keep it under 8,000 characters.' }, { status: 413 });

        const history = Array.isArray(body.history)
            ? body.history.slice(-12).filter((item: any) => ['user', 'model'].includes(item?.role) && typeof item?.text === 'string').map((item: any) => ({ role: item.role, text: item.text.slice(0, 4000) }))
            : [];

        const { profile, dataClient } = await authenticateAiRequest(req);

        // Short-circuit health-checks to allow quick smoke tests.
        if (message.toLowerCase().includes('health check')) {
            return NextResponse.json({ text: 'OK' });
        }

        try {
            // The pages this user can open come from the chat screen's own menu
            // (the route list is a browser module). Only used to describe the
            // system and to validate "open page" buttons; permissions are still
            // enforced by the pages, the workflow engine and the database.
            const answer = await askCompanyBrain({ db: dataClient, profile, pages: cleanPages(body.pages), history, message });
            return NextResponse.json({
                ...answer,
                generatedAt: new Date().toISOString(),
                source: 'current fleet, trip, finance and operations records',
            });
        } catch (err: any) {
            console.error('AI provider failed:', err);
            return NextResponse.json({ error: 'AI provider is unavailable. Check GROQ_API_KEY, GEMINI_API_KEY or OPENROUTER_API_KEY and retry.', code: 'AI_PROVIDER_UNAVAILABLE' }, { status: 502 });
        }
    } catch (err: any) {
        console.error('API ask-company error:', err);
        const status = err instanceof AiRequestAuthError ? err.status : 500;
        return NextResponse.json({ error: err.message || 'Server error' }, { status });
    }
}
