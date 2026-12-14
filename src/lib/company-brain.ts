import 'server-only';

// The company AI's "brain", shared by the AI chat and the Company AI agents.
// It reads live records as the signed-in person (row-level security applies),
// can look things up with tools, and can offer buttons that the person must
// confirm. Nothing here writes business data.

import SYSTEM_PROMPT from '@/ai/flows/company-chat.server';
import { computeBusinessMetrics, getFleetContext } from '@/lib/ai-database-context';
import { generateAI, generateAIWithTools } from '@/lib/ai-provider';
import { AI_TOOLS, runAiTool, type AiAction, type AiPage } from '@/lib/ai-tools';
import { guardAnswer } from '@/lib/ai-answer-guard';

export interface BrainProfile { id: string; name?: string | null; email?: string | null; role?: string | null }
export interface BrainTurn { role: 'user' | 'model'; text: string }

export interface BrainAnswer {
    text: string;
    provider: string;
    actions: AiAction[];
    lookedUp: string[];
    dataHealth?: unknown;
}

/** Clean the list of pages a browser sends: only same-site paths, short labels. */
export function cleanPages(raw: unknown): AiPage[] {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, 400)
        .filter((x: any) => typeof x?.path === 'string' && x.path.startsWith('/') && typeof x?.label === 'string')
        .map((x: any) => ({ label: String(x.label).slice(0, 80), path: String(x.path).slice(0, 120), category: x.category ? String(x.category).slice(0, 30) : undefined }));
}

/**
 * Ask the company AI. `focus` narrows it to one job (used by the agents);
 * without it, it is the general analyst.
 */
export async function askCompanyBrain(opts: {
    db: any;
    profile: BrainProfile;
    pages: AiPage[];
    history: BrainTurn[];
    message: string;
    focus?: string;
    maxSteps?: number;
}): Promise<BrainAnswer> {
    const { db, profile, pages, history, message, focus } = opts;

    const dbContext = await getFleetContext(db);
    const computed = computeBusinessMetrics(dbContext);
    const currencies = new Set([...Object.keys(computed.revenueThisMonthByCurrency), ...Object.keys(computed.expensesThisMonthByCurrency)]);
    const profitThisMonthByCurrency = Object.fromEntries([...currencies].map((currency) => [
        currency,
        (computed.revenueThisMonthByCurrency[currency] || 0) - (computed.expensesThisMonthByCurrency[currency] || 0),
    ]));
    const liveMetrics = {
        fleetSize: dbContext.vehicles.length,
        utilization: `${computed.fleetUtilization}%`,
        activeTrips: computed.activeTripsCount,
        revenue: computed.revenueThisMonthByCurrency,
        expenses: computed.expensesThisMonthByCurrency,
        profit: profitThisMonthByCurrency,
        activeContracts: computed.activeContracts,
        expiringContracts: computed.expiringContracts,
        overdueMaintenanceCount: computed.overdueMaintenanceCount,
        totalFuelCost: computed.totalFuelCost,
        fuel30d: { cost: computed.fuelCost30d, litres: computed.fuelLitres30d, fills: computed.fuelFills30d },
        monthlyTrips: computed.deliveredTripsThisMonthCount,
        openQuotations: computed.openQuotationsCount,
        overdueReceivables: computed.overdueReceivablesByCurrency,
    };
    const identity = { email: profile.email || '', name: profile.name || null, role: profile.role || null };

    const focusBlock = focus
        ? `\n\n=== YOUR JOB RIGHT NOW ===\n${focus}\nStay on this job. Look the facts up with your tools before you answer; never guess numbers. Lead with the most important finding in one sentence, then the details, then "Next step:". If the data needed is missing, say exactly what is missing and where in the system it should be recorded.`
        : '';

    const messages = [
        ...history.slice(-12).map((h) => ({ role: h.role, content: [{ text: h.text.slice(0, 4000) }] })),
        { role: 'user', content: [{ text: message }] },
    ] as any;

    const actions: AiAction[] = [];
    const toolCtx = { db, role: profile.role ? String(profile.role).toUpperCase() : null, userId: profile.id, pages, actions };

    const smart = await generateAIWithTools({
        system: SYSTEM_PROMPT(liveMetrics, dbContext, identity, { withTools: true }) + focusBlock,
        messages,
        tools: AI_TOOLS,
        runTool: (name, args) => runAiTool(toolCtx, name, args),
        maxSteps: opts.maxSteps,
    });
    // No provider could use tools: answer from the snapshot instead.
    const result = smart ?? (await generateAI({ system: SYSTEM_PROMPT(liveMetrics, dbContext, identity) + focusBlock, messages }));

    // Turn button requests written as text into real (permission-checked)
    // buttons, and drop claims of buttons that don't exist.
    const text = await guardAnswer(result.text, (args) => runAiTool(toolCtx, 'propose_action', args), () => actions.length);

    return {
        text,
        provider: (result as any).model ? `${result.provider} (${(result as any).model})` : result.provider,
        actions,
        lookedUp: smart?.toolCalls ?? [],
        dataHealth: dbContext.dataHealth,
    };
}
