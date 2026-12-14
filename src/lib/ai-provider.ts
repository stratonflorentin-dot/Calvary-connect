// Server-side AI provider abstraction.
//
// Four free-tier providers, all spoken to through the same OpenAI-compatible
// chat API. Each has a list of models; a model that errors (retired, not free
// any more, rate-limited) is skipped and the next one tried, then the next
// provider. One provider's outage or used-up quota doesn't take the AI down.
//
// Default order: Groq (fastest, ~0.5 s) → Google Gemini (free key from
// aistudio.google.com, much higher per-minute allowance) → OpenRouter free
// models → Hugging Face. AI_PROVIDER (groq | gemini | openrouter |
// huggingface) moves one to the front.
//
// Models, checked live on 2026-12-14 (free models come and go, so each list
// can be overridden with a comma-separated env var, tried before these):
//   Groq        GROQ_MODEL        openai/gpt-oss-120b, qwen/qwen3.8-27b, openai/gpt-oss-20b
//   Gemini      GEMINI_MODEL      gemini-3-flash-preview, gemini-3.5-flash, gemini-3.5-flash-lite, gemini-3.1-flash-lite
//               (Pro / Gemini 4 have no free quota; 2.5 is closed to new keys)
//   OpenRouter  OPENROUTER_MODEL  NVIDIA Nemotron 3 Ultra / 3.5 Super / 3.5 Lightning, Meta Muse Ember (all ":free")
//   HuggingFace HF_MODEL          openai/gpt-oss-120b (uses the account's monthly credit)

type Msg = { role: string; content: Array<{ text: string }> };
type Usage = { tokensIn: number; tokensOut: number } | null;
type Result = { text: string; provider: string; usage: Usage; model?: string };

const DEFAULT_MODELS = {
    groq: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'],
    gemini: ['gemini-3-flash-preview', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
    openrouter: [
        'nvidia/nemotron-3-ultra-550b-a55b:free',
        'nvidia/nemotron-3.5-super-vl:free',
        'meta/muse-ember-1.1:free',
        'nvidia/nemotron-3.5-lightning:free',
    ],
    huggingface: ['openai/gpt-oss-120b'],
};

/** Env override first (comma-separated), then the defaults, without repeats. */
function modelList(envValue: string | undefined, defaults: string[]): string[] {
    const fromEnv = (envValue || '').split(',').map((m) => m.trim()).filter(Boolean);
    return [...new Set([...fromEnv, ...defaults])];
}

async function chatCompletion(opts: {
    provider: string;
    url: string;
    key: string;
    model: string;
    system: string;
    messages: Msg[];
    maxTokens: number;
    extraHeaders?: Record<string, string>;
}): Promise<Result> {
    const body = {
        model: opts.model,
        max_tokens: opts.maxTokens,
        messages: [
            { role: 'system', content: opts.system },
            ...opts.messages.map((m) => ({ role: m.role === 'model' ? 'assistant' : m.role, content: m.content[0]?.text ?? '' })),
        ],
    };
    const resp = await fetch(opts.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opts.key}`, ...(opts.extraHeaders ?? {}) },
        body: JSON.stringify(body),
        // A free model that hangs shouldn't hold the user up; the next one is tried.
        signal: AbortSignal.timeout(60_000),
    });
    const raw = await resp.text();
    if (!resp.ok) throw new Error(`${opts.provider} ${opts.model} status=${resp.status} body=${raw.slice(0, 500)}`);

    const json = JSON.parse(raw);
    const text = json?.choices?.[0]?.message?.content || json?.choices?.[0]?.text || '';
    if (!String(text).trim()) throw new Error(`${opts.provider} ${opts.model} returned an empty answer`);
    const usage: Usage = json?.usage
        ? { tokensIn: Number(json.usage.prompt_tokens) || 0, tokensOut: Number(json.usage.completion_tokens) || 0 }
        : null;
    return { text: String(text), provider: opts.provider, usage, model: opts.model };
}

export async function generateAI(opts: { system: string; messages: Msg[]; maxTokens?: number }): Promise<Result> {
    const { system, messages, maxTokens = 1000 } = opts;
    const preferred = (process.env.AI_PROVIDER || '').toLowerCase();
    const env = process.env;

    const providers = [
        {
            name: 'groq',
            key: env.GROQ_API_KEY,
            url: 'https://api.groq.com/openai/v1/chat/completions',
            models: modelList(env.GROQ_MODEL, DEFAULT_MODELS.groq),
        },
        {
            name: 'gemini',
            key: env.GEMINI_API_KEY,
            url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
            models: modelList(env.GEMINI_MODEL, DEFAULT_MODELS.gemini),
        },
        {
            name: 'openrouter',
            key: env.OPENROUTER_API_KEY,
            // Was once 'https://api.openrouter.ai/...', a host that doesn't resolve.
            url: `${env.OPENROUTER_BASE_URL || env.NEXT_PUBLIC_OPENROUTER_BASE_URL || 'https://openrouter.ai/api'}/v1/chat/completions`,
            models: modelList(env.OPENROUTER_MODEL || env.NEXT_PUBLIC_OPENROUTER_MODEL, DEFAULT_MODELS.openrouter),
            extraHeaders: { 'X-Title': 'Calvary Connect' },
        },
        {
            // Hugging Face Inference Providers. A read token, or a fine-grained
            // one with "Make calls to Inference Providers", is enough.
            name: 'huggingface',
            key: env.HF_TOKEN,
            url: 'https://router.huggingface.co/v1/chat/completions',
            models: modelList(env.HF_MODEL, DEFAULT_MODELS.huggingface),
        },
    ].filter((p) => !!p.key);

    const wanted = preferred === 'genkit' ? 'groq' : preferred === 'hf' ? 'huggingface' : preferred === 'google' ? 'gemini' : preferred;
    const order = [...providers.filter((p) => p.name === wanted), ...providers.filter((p) => p.name !== wanted)];
    if (order.length === 0) {
        throw new Error('No AI provider is configured. Set GROQ_API_KEY, OPENROUTER_API_KEY or HF_TOKEN.');
    }

    let lastError: unknown;
    for (const p of order) {
        for (const model of p.models) {
            try {
                return await chatCompletion({ provider: p.name, url: p.url, key: p.key!, model, system, messages, maxTokens, extraHeaders: p.extraHeaders });
            } catch (err: any) {
                lastError = err;
                console.warn(`AI ${p.name}/${model} failed, trying the next one:`, String(err?.message || err).slice(0, 300));
                // Out of credit or bad key: the provider's other models fail the same way.
                if (/status=(401|402|403)\b/.test(String(err?.message))) break;
            }
        }
    }
    throw lastError;
}

/**
 * Answer with tool use: the model may call `tools` (OpenAI function-calling
 * format) up to `maxSteps` rounds; `runTool` executes each call. Tries the
 * same providers and models as generateAI, skipping any that reject tools.
 * Returns null when no provider could do tool calling, so the caller can
 * fall back to a plain generateAI answer.
 */
export async function generateAIWithTools(opts: {
    system: string;
    messages: Msg[];
    tools: readonly any[];
    runTool: (name: string, args: any) => Promise<unknown>;
    maxSteps?: number;
    maxTokens?: number;
}): Promise<(Result & { toolCalls: string[] }) | null> {
    const { system, tools, runTool, maxSteps = 6, maxTokens = 1200 } = opts;
    const env = process.env;
    const preferred = (env.AI_PROVIDER || '').toLowerCase();
    // Tool calling works on Groq's gpt-oss/qwen and Gemini Flash; the
    // OpenRouter free models are tried after them. (Hugging Face is left out here:
    // its credit runs out fast with multi-step calls.)
    const providers = [
        { name: 'groq', key: env.GROQ_API_KEY, url: 'https://api.groq.com/openai/v1/chat/completions', models: modelList(env.GROQ_MODEL, DEFAULT_MODELS.groq) },
        { name: 'gemini', key: env.GEMINI_API_KEY, url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', models: modelList(env.GEMINI_MODEL, DEFAULT_MODELS.gemini) },
        { name: 'openrouter', key: env.OPENROUTER_API_KEY, url: `${env.OPENROUTER_BASE_URL || env.NEXT_PUBLIC_OPENROUTER_BASE_URL || 'https://openrouter.ai/api'}/v1/chat/completions`, models: modelList(env.OPENROUTER_MODEL || env.NEXT_PUBLIC_OPENROUTER_MODEL, DEFAULT_MODELS.openrouter) },
    ].filter((p) => !!p.key);
    const order = [...providers.filter((p) => p.name === preferred), ...providers.filter((p) => p.name !== preferred)];

    const base = [
        { role: 'system', content: system },
        ...opts.messages.map((m) => ({ role: m.role === 'model' ? 'assistant' : m.role, content: m.content[0]?.text ?? '' })),
    ];

    for (const p of order) {
        for (const model of p.models) {
            const convo: any[] = [...base];
            const toolCalls: string[] = [];
            const said: string[] = [];
            const usage = { tokensIn: 0, tokensOut: 0 };
            try {
                let retried = false;
                for (let step = 0; step <= maxSteps; step++) {
                    const lastStep = step === maxSteps;
                    const resp = await fetch(p.url, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
                        body: JSON.stringify({
                            model,
                            messages: convo,
                            max_tokens: maxTokens,
                            // gpt-oss thinks before answering; "low" keeps that short so
                            // answers fit Groq's free 8,000 tokens-per-minute limit.
                            ...(p.name === 'groq' && model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}),
                            // On the last round, force a written answer.
                            ...(lastStep ? {} : { tools, tool_choice: 'auto' }),
                        }),
                        // Gemini models under heavy load can hang; move on sooner.
                        signal: AbortSignal.timeout(p.name === 'gemini' ? 35_000 : 60_000),
                    });
                    const raw = await resp.text();
                    // Per-minute limit hit: if the wait is short, wait once and redo this round.
                    if (resp.status === 429 && !retried) {
                        const wait = Number(resp.headers.get('retry-after'))
                            || Number(raw.match(/try again in ([\d.]+)s/)?.[1])
                            || Number(raw.match(/"retryDelay":\s*"([\d.]+)s"/)?.[1]); // Gemini
                        if (wait > 0 && wait <= 15) {
                            retried = true;
                            await new Promise((r) => setTimeout(r, Math.ceil(wait * 1000) + 250));
                            step--;
                            continue;
                        }
                    }
                    if (!resp.ok) throw new Error(`${p.name} ${model} status=${resp.status} body=${raw.slice(0, 400)}`);
                    const json = JSON.parse(raw);
                    usage.tokensIn += Number(json?.usage?.prompt_tokens) || 0;
                    usage.tokensOut += Number(json?.usage?.completion_tokens) || 0;
                    const msg = json?.choices?.[0]?.message ?? {};
                    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

                    if (calls.length === 0) {
                        const last = String(msg.content ?? '').trim();
                        // Some models (Gemini) write part of the answer in the same
                        // turn as a look-up; keep that text instead of dropping it.
                        const text = [...said, last].filter(Boolean).join('\n\n').trim();
                        if (!text) throw new Error(`${p.name} ${model} returned an empty answer`);
                        return { text, provider: p.name, model, usage, toolCalls };
                    }
                    if (String(msg.content ?? '').trim().length > 40) said.push(String(msg.content).trim());

                    convo.push({ role: 'assistant', content: msg.content ?? '', tool_calls: calls });
                    for (const call of calls.slice(0, 6)) {
                        let args: any = {};
                        try { args = JSON.parse(call?.function?.arguments || '{}'); } catch { args = {}; }
                        const name = String(call?.function?.name || '');
                        toolCalls.push(name);
                        const result = await runTool(name, args);
                        // Keep tool output small: free tiers have tight token-per-minute limits.
                        convo.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result).slice(0, 6000) });
                    }
                }
            } catch (err: any) {
                console.warn(`AI tools ${p.name}/${model} failed, trying the next one:`, String(err?.message || err).slice(0, 300));
                if (/status=(401|402|403)\b/.test(String(err?.message))) break;
            }
        }
    }
    return null;
}

export async function generateStructuredAI<T>(
    opts: { system: string; messages: Msg[]; maxTokens?: number },
    schema: { safeParse(value: unknown): { success: boolean; data?: T; error?: { message?: string } } },
): Promise<{ output: T; provider: string }> {
    const generated = await generateAI(opts);
    const cleaned = generated.text.trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/```\s*$/i, '');
    let candidate: unknown;
    try {
        candidate = JSON.parse(cleaned);
    } catch {
        throw new Error('AI response was not valid JSON. Retry the request.');
    }
    const parsed = schema.safeParse(candidate);
    if (!parsed.success || parsed.data === undefined) {
        throw new Error(`AI response did not match the expected format${parsed.error?.message ? `: ${parsed.error.message}` : '.'}`);
    }
    return { output: parsed.data, provider: generated.provider };
}

function ensureServer() {
    if (typeof window !== 'undefined') throw new Error('ai-provider must be used on server');
}
