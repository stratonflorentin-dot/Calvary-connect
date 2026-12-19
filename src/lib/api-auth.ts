import 'server-only';

import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';

/**
 * One sign-in and role check for API routes.
 *
 * API routes have no cookie session: the browser sends its Supabase access
 * token as `Authorization: Bearer <token>` (see `authHeaders()` in
 * `@/lib/auth-headers`). Scheduled jobs may instead present the shared
 * CRON_SECRET when `allowCron` is set.
 *
 * Returns the service-role client for the route to use, so a route must only
 * call this before doing anything with that client.
 */
export class ApiAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = 'ApiAuthError';
    this.status = status;
  }
}

export interface StaffContext {
  admin: ReturnType<typeof supabaseAdmin>;
  /** null when the caller is the scheduled job (CRON_SECRET). */
  user: { id: string; email?: string | null } | null;
  role: string | null;
  name: string | null;
}

export async function requireStaff(
  request: Request,
  roles: readonly string[] | null,
  opts: { allowCron?: boolean } = {},
): Promise<StaffContext> {
  const token = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) throw new ApiAuthError('Sign in to continue.');

  const admin = supabaseAdmin();
  if (opts.allowCron && process.env.CRON_SECRET && token === process.env.CRON_SECRET) {
    return { admin, user: null, role: null, name: 'scheduled job' };
  }

  const { data: { user }, error } = await admin.auth.getUser(token);
  if (error || !user) throw new ApiAuthError('Your session has expired. Sign in again.');

  const { data: profile } = await admin
    .from('user_profiles')
    .select('role, name, status')
    .eq('id', user.id)
    .maybeSingle();
  const status = String(profile?.status ?? '').toLowerCase();
  if (!profile || status === 'deleted' || status === 'inactive' || status === 'suspended') {
    throw new ApiAuthError('Your user account is not active.', 403);
  }
  const role = String(profile.role ?? '').toUpperCase();
  if (roles && !roles.includes(role)) {
    throw new ApiAuthError('Your role is not allowed to do this.', 403);
  }
  return { admin, user: { id: user.id, email: user.email }, role, name: profile.name ?? user.email ?? null };
}

/** Turns an ApiAuthError (or anything else) into a JSON error response. */
export function apiErrorResponse(err: unknown, fallback = 'Something went wrong.') {
  if (err instanceof ApiAuthError) {
    return NextResponse.json({ ok: false, error: err.message }, { status: err.status });
  }
  const message = err instanceof Error ? err.message : fallback;
  return NextResponse.json({ ok: false, error: message || fallback }, { status: 500 });
}
