-- Read-only security check for the live database. Changes nothing.
-- Paste into the Supabase SQL Editor and run each query. Every row returned
-- is something to fix before go-live.

-- 1. Tables in the public schema with row level security OFF.
--    Anyone holding the public (anon) key can read and change these.
SELECT c.relname AS table_without_rls
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
 ORDER BY 1;

-- 2. Rules that let anyone, or any signed-in user, change rows with no
--    condition at all (USING true / WITH CHECK true on insert/update/delete).
SELECT tablename, policyname, cmd, roles, qual, with_check
  FROM pg_policies
 WHERE schemaname = 'public'
   AND cmd IN ('ALL', 'INSERT', 'UPDATE', 'DELETE')
   AND (coalesce(qual, 'true') = 'true' OR coalesce(with_check, 'true') = 'true')
   AND (roles @> ARRAY['public']::name[] OR roles @> ARRAY['anon']::name[] OR roles @> ARRAY['authenticated']::name[])
 ORDER BY tablename, policyname;

-- 3. Rules that let the public (not signed in) read a table.
SELECT tablename, policyname, qual
  FROM pg_policies
 WHERE schemaname = 'public'
   AND cmd IN ('SELECT', 'ALL')
   AND (roles @> ARRAY['public']::name[] OR roles @> ARRAY['anon']::name[])
 ORDER BY tablename;

-- 4. Database functions that run with owner rights and that anyone not
--    signed in may call. Each should check the caller's role itself.
SELECT p.proname AS function_name, pg_get_function_identity_arguments(p.oid) AS arguments
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.prosecdef
   AND has_function_privilege('anon', p.oid, 'execute')
 ORDER BY 1;

-- 5. Users whose role is not one the app knows (they see a broken menu).
SELECT id, name, email, role, status
  FROM user_profiles
 WHERE upper(coalesce(role, '')) NOT IN
       ('CEO','ADMIN','OPERATOR','DRIVER','MECHANIC','ACCOUNTANT','HR','SALESMAN','WAREHOUSE_STAFF','CASHIER')
 ORDER BY created_at;
