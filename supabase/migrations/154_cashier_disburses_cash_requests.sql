-- 154_cashier_disburses_cash_requests.sql
-- The cashier pays out approved cash requests.
--
-- Before this, only the CEO, Admin and Accountant could mark a request as
-- paid out ('disbursed'), and the cashier, who actually hands the cash over,
-- couldn't even read the requests. The bank posting function
-- (post_bank_transaction, migration 130) already allows CASHIER, so the only
-- gap was row access on cash_requests.
--
-- What the cashier gets, and no more:
--   * read every cash request (to see what is approved and waiting);
--   * change a request only from 'approved' to 'disbursed'.
-- Approving, rejecting and retiring stay with the existing finance roles
-- (cash_requests_update_privileged, migration 121). Policies are permissive,
-- so these add to the existing ones and change nothing for other roles.
--
-- Safe to run more than once.

DROP POLICY IF EXISTS cash_requests_select_cashier ON public.cash_requests;
CREATE POLICY cash_requests_select_cashier ON public.cash_requests
  FOR SELECT
  USING (current_user_role() = 'CASHIER');

DROP POLICY IF EXISTS cash_requests_disburse_cashier ON public.cash_requests;
CREATE POLICY cash_requests_disburse_cashier ON public.cash_requests
  FOR UPDATE
  USING (current_user_role() = 'CASHIER' AND status = 'approved')
  WITH CHECK (current_user_role() = 'CASHIER' AND status = 'disbursed');

-- A row policy can't compare old and new values, so this trigger makes sure
-- the cashier's payout can't also change what was approved.
CREATE OR REPLACE FUNCTION public.cash_requests_cashier_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user_role() = 'CASHIER' AND (
       NEW.amount IS DISTINCT FROM OLD.amount
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.requester_id IS DISTINCT FROM OLD.requester_id
    OR NEW.purpose IS DISTINCT FROM OLD.purpose
  ) THEN
    RAISE EXCEPTION 'A cashier can pay out a cash request but not change its amount, currency, requester or purpose.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cash_requests_cashier_guard ON public.cash_requests;
CREATE TRIGGER trg_cash_requests_cashier_guard
  BEFORE UPDATE ON public.cash_requests
  FOR EACH ROW EXECUTE FUNCTION public.cash_requests_cashier_guard();

INSERT INTO public.schema_migrations (version) VALUES ('154_cashier_disburses_cash_requests.sql')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
