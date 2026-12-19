import { supabase } from '@/lib/supabase';

/**
 * Headers for calling this app's own API routes from the browser: the
 * signed-in user's access token, which the route checks with requireStaff().
 */
export async function authHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  return {
    ...(extra ?? {}),
    ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
  };
}
