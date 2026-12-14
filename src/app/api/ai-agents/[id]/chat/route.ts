import { NextRequest, NextResponse } from 'next/server';
import { requireAgentAccess, authErrorResponse } from '@/lib/ai-agents/auth';
import { getAgentById } from '@/lib/ai-agents/roster';
import { cleanPages } from '@/lib/company-brain';

export const maxDuration = 120;

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const { admin, userId } = await requireAgentAccess(request);
    const agent = getAgentById(id);
    if (!agent) {
      return NextResponse.json({ error: 'Unknown agent' }, { status: 404 });
    }

    const { data } = await admin
      .from('ai_agent_messages')
      .select('id, role, content, created_at')
      .eq('agent_id', agent.id)
      .eq('user_id', userId)
      .order('created_at', { ascending: true })
      .limit(50);

    return NextResponse.json({ messages: data || [] });
  } catch (err: any) {
    const { status, body } = authErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const { admin, userId } = await requireAgentAccess(request);
    const agent = getAgentById(id);
    if (!agent) {
      return NextResponse.json({ error: 'Unknown agent' }, { status: 404 });
    }

    const { error } = await admin
      .from('ai_agent_messages')
      .delete()
      .eq('agent_id', agent.id)
      .eq('user_id', userId);
    if (error) throw error;

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    const { status, body } = authErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const { admin, userId, profile, dataClient } = await requireAgentAccess(request);
    const agent = getAgentById(id);
    if (!agent) {
      return NextResponse.json({ error: 'Unknown agent' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const message: string = typeof body?.message === 'string' ? body.message.trim() : '';
    if (!message) {
      return NextResponse.json({ error: 'message is required' }, { status: 400 });
    }
    if (message.length > 4000) {
      return NextResponse.json({ error: 'Keep the message under 4,000 characters.' }, { status: 413 });
    }

    const { data: priorMessages } = await admin
      .from('ai_agent_messages')
      .select('role, content')
      .eq('agent_id', agent.id)
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(12);
    const history = (priorMessages || []).slice().reverse().map((h: any) => ({
      role: (h.role === 'assistant' ? 'model' : 'user') as 'model' | 'user',
      text: String(h.content || ''),
    }));

    await admin.from('ai_agent_messages').insert({ agent_id: agent.id, user_id: userId, role: 'user', content: message });

    let answer;
    try {
      answer = await agent.chat({ db: dataClient, profile, pages: cleanPages(body?.pages) }, history, message);
    } catch (err: any) {
      console.error(`Agent ${agent.id} chat failed:`, err);
      return NextResponse.json({ error: 'The AI is busy or unavailable right now. Try again in a minute.' }, { status: 502 });
    }

    await admin.from('ai_agent_messages').insert({ agent_id: agent.id, user_id: userId, role: 'assistant', content: answer.text });

    return NextResponse.json({ reply: answer.text, actions: answer.actions, lookedUp: answer.lookedUp, provider: answer.provider });
  } catch (err: any) {
    const { status, body } = authErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}
