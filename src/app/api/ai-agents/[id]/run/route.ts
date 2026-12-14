import { NextRequest, NextResponse } from 'next/server';
import { requireAgentAccess, authErrorResponse } from '@/lib/ai-agents/auth';
import { getAgentById } from '@/lib/ai-agents/roster';
import { cleanPages } from '@/lib/company-brain';

export const maxDuration = 120;

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const { admin, userId, profile, dataClient } = await requireAgentAccess(request);
    const agent = getAgentById(id);
    if (!agent) {
      return NextResponse.json({ error: 'Unknown agent' }, { status: 404 });
    }
    const body = await request.json().catch(() => ({}));

    let result;
    try {
      result = await agent.run({ db: dataClient, profile, pages: cleanPages(body?.pages) });
    } catch (err: any) {
      console.error(`Agent ${agent.id} run failed:`, err);
      result = { status: 'error' as const, summary: 'The AI is busy or unavailable right now. Try again in a minute.' };
    }

    const { error: saveError } = await admin.from('ai_agent_runs').insert({
      agent_id: agent.id,
      status: result.status,
      summary: result.summary,
      data: { actions: result.actions ?? [], lookedUp: result.lookedUp ?? [], provider: result.provider ?? null },
      triggered_by: userId,
    });
    if (saveError) console.warn(`Agent ${agent.id} run not saved:`, saveError.message);

    return NextResponse.json({ ...result, ranAt: new Date().toISOString() });
  } catch (err: any) {
    const { status, body } = authErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}
