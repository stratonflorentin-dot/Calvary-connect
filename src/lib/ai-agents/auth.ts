import 'server-only';
import { NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { AiRequestAuthError, authenticateAiRequest } from '@/lib/ai-request-auth';

const ALLOWED_ROLES = ['CEO', 'ADMIN'];

/**
 * Shared gate for the AI agent routes. Checks the browser's session and role,
 * and returns:
 * - dataClient: reads business data AS the signed-in person (row-level
 *   security applies), used by the agents themselves;
 * - admin: used only for the agents' own run and chat history tables.
 */
export async function requireAgentAccess(request: NextRequest) {
  let auth: Awaited<ReturnType<typeof authenticateAiRequest>>;
  try {
    auth = await authenticateAiRequest(request);
  } catch (err: any) {
    const status = err instanceof AiRequestAuthError ? err.status : 401;
    throw new Error(`${status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED'}: ${err?.message || 'sign in again'}`);
  }
  if (!ALLOWED_ROLES.includes(String(auth.profile.role || '').toUpperCase())) {
    throw new Error('FORBIDDEN: not authorized to use AI agents');
  }
  return { admin: supabaseAdmin(), userId: auth.user.id, profile: auth.profile, dataClient: auth.dataClient };
}

export function authErrorResponse(err: any): { status: number; body: { error: string } } {
  const message = err?.message || 'Server error';
  const status = message.startsWith('UNAUTHORIZED') ? 401 : message.startsWith('FORBIDDEN') ? 403 : 500;
  return { status, body: { error: message.replace(/^(UNAUTHORIZED|FORBIDDEN):\s*/, '') } };
}
