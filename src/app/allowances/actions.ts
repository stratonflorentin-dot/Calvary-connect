"use server";

import { createClient } from "@supabase/supabase-js";
import { requireRole } from "@/lib/server-action-auth";

// Who may read/act on payroll — matches /allowances allowedRoles in route-config.
const PAYROLL_ROLES = ["CEO", "ADMIN", "HR", "ACCOUNTANT"];

/**
 * Rejects approving payroll for a period that hasn't ended yet. The period
 * selector used to offer hardcoded future months with nothing stopping HR
 * from picking one and immediately approving + paying it — workers getting
 * salary before their actual pay date. `period` is a free-text "Month Year"
 * string (see selectablePayrollPeriods() in allowances/page.tsx); parses to
 * end-of-month and compares against now. Unparseable periods (older
 * records, or a period string outside the "Month Year" format) are let
 * through rather than blocked, since this only needs to catch the
 * reproducible bug — a genuinely unparseable value isn't that.
 */
function assertPeriodHasElapsed(period: string): void {
  const parsed = new Date(`1 ${period}`);
  if (Number.isNaN(parsed.getTime())) return;
  const endOfPeriod = new Date(parsed.getFullYear(), parsed.getMonth() + 1, 0, 23, 59, 59, 999);
  if (endOfPeriod > new Date()) {
    throw new Error(`Cannot approve payroll for ${period} — that period hasn't ended yet.`);
  }
}

function getAdminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error("Missing Supabase admin credentials");
  }
  return createClient(supabaseUrl, supabaseServiceKey);
}

/**
 * Active bank accounts for a currency — used by the Mark Paid account
 * picker, since markPayrollPaidAction can no longer guess which one to
 * debit when more than one is active (see
 * 115_driver_allowances_bank_account_id.sql).
 */
export async function getActiveBankAccountsAction(accessToken: string, currency: string = "TZS") {
  try {
    const { admin: supabaseAdmin } = await requireRole(accessToken, PAYROLL_ROLES);
    const { data, error } = await supabaseAdmin
      .from("bank_accounts")
      .select("id, account_name, currency")
      .eq("currency", currency)
      .eq("is_active", true)
      .order("account_name");
    if (error) throw error;
    return { success: true, accounts: data || [] };
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to load bank accounts", accounts: [] };
  }
}

/** Fetches all active worker profiles including base salary information */
export async function getWorkersAction(accessToken: string) {
  try {
    const { admin: supabaseAdmin } = await requireRole(accessToken, PAYROLL_ROLES);
    const { data, error } = await supabaseAdmin
      .from("user_profiles")
      .select("id, name, email, role, status, salary, avatar_url, phone, hire_date, employee_id")
      .order("name", { ascending: true });

    if (error) throw error;
    return { success: true, workers: data || [] };
  } catch (error: any) {
    console.error("Failed to fetch workers:", error);
    return { success: false, error: error.message || "Failed to load workers" };
  }
}

/** Inserts a manual payroll record for an employee */
export async function savePayrollAction(payrollData: {
  employeeId: string;
  employeeName: string;
  role: string;
  baseSalary: number;
  allowances: number;
  deductions: number;
  netSalary: number;
  period: string;
  paymentMethod: string;
  note?: string;
}, accessToken: string) {
  try {
    const { admin: supabaseAdmin } = await requireRole(accessToken, PAYROLL_ROLES);
    const now = new Date().toISOString();

    // Fetch the profile to get their unique department-prefixed employee_id
    const { data: profile } = await supabaseAdmin
      .from("user_profiles")
      .select("employee_id")
      .eq("id", payrollData.employeeId)
      .single();
    
    const employeeIdText = profile?.employee_id || null;

    // Package the detailed salary breakdown in the reason field
    const reasonBreakdown = JSON.stringify({
      baseSalary: payrollData.baseSalary,
      allowances: payrollData.allowances,
      deductions: payrollData.deductions,
      period: payrollData.period,
      paymentMethod: payrollData.paymentMethod,
      note: payrollData.note || "Manual payroll entry"
    });

    // 1. Insert into driver_allowances (primary table for frontend grid)
    const { data: driverAllowanceRecord, error: errD } = await supabaseAdmin
      .from("driver_allowances")
      .insert({
        driver_id: payrollData.employeeId,
        employee_id: employeeIdText,
        driver_name: payrollData.employeeName,
        worker_name: payrollData.employeeName, // Fallback for legacy schemas
        role: payrollData.role,
        amount: payrollData.netSalary,
        type: "payroll",
        status: "pending",
        reason: reasonBreakdown,
        currency: "TZS",
        created_at: now,
        updated_at: now
      })
      .select()
      .single();

    if (errD) throw errD;

    // Note: this used to also attempt a "backup" insert into a legacy
    // `allowances` table, but that table's own CHECK constraint only
    // allows type IN ('DAILY_ALLOWANCE','TRIP_ALLOWANCE','MEAL_ALLOWANCE',
    // 'ACCOMMODATION') — "payroll" was never a legal value there, so that
    // insert failed on every single call (silently, via a swallowed
    // catch). driver_allowances is the real, working table — used
    // directly by getPayrollHistoryAction and everywhere else in this
    // file — so the dead write was removed rather than "fixed" toward a
    // table nothing in this codebase actually reads for payroll data.

    return { success: true, record: driverAllowanceRecord };
  } catch (error: any) {
    console.error("Failed to save payroll record:", error);
    return { success: false, error: error.message || "Failed to process payroll entry" };
  }
}

/** Fetches full payroll and allowance history with profile joins */
export async function getPayrollHistoryAction(accessToken: string) {
  try {
    const { admin: supabaseAdmin } = await requireRole(accessToken, PAYROLL_ROLES);
    
    // We fetch from driver_allowances and join with user_profiles
    const { data, error } = await supabaseAdmin
      .from("driver_allowances")
      .select(`
        *,
        user_profiles!driver_id(name, avatar_url, role, employee_id)
      `)
      .order("created_at", { ascending: false });

    if (error) throw error;

    // Format profiles correctly
    const formatted = data?.map((item: any) => ({
      ...item,
      employee_name: item.user_profiles?.name || item.driver_name || "Unknown Worker",
      avatar_url: item.user_profiles?.avatar_url || null,
      worker_role: item.user_profiles?.role || item.role || "Employee",
      employee_id: item.employee_id || item.user_profiles?.employee_id || "N/A"
    })) || [];

    return { success: true, history: formatted };
  } catch (error: any) {
    console.error("Failed to load payroll history:", error);
    return { success: false, error: error.message || "Failed to load history" };
  }
}

/** Approves a payroll record and creates a corresponding expense/invoice */
export async function approvePayrollRecordAction(id: string, accessToken: string) {
  try {
    // Approver is the verified session user, not a client-supplied id.
    const { admin: supabaseAdmin, user: approver } = await requireRole(accessToken, PAYROLL_ROLES);
    const now = new Date().toISOString();

    // 1. Fetch the payroll record from driver_allowances, joining the user profile
    const { data: record, error: fetchErr } = await supabaseAdmin
      .from("driver_allowances")
      .select(`
        *,
        user_profiles!driver_id(employee_id)
      `)
      .eq("id", id)
      .single();

    if (fetchErr || !record) {
      throw new Error("Payroll record not found: " + (fetchErr?.message || "Unknown error"));
    }

    // Determine the final employee ID string
    const employeeIdText = record.employee_id || record.user_profiles?.employee_id || null;

    // Parse the reason JSON to extract breakdown
    let baseSalary = record.amount;
    let allowances = 0;
    let deductions = 0;
    let period = "Current Month";
    let note = "Manual payroll entry";

    try {
      if (record.reason && record.reason.startsWith("{")) {
        const parsed = JSON.parse(record.reason);
        baseSalary = parsed.baseSalary || 0;
        allowances = parsed.allowances || 0;
        deductions = parsed.deductions || 0;
        period = parsed.period || period;
        note = parsed.note || note;
      }
    } catch (e) {
      note = record.reason || note;
    }

    // Re-approving an already-approved/paid/rejected record (double-click,
    // retry) would otherwise insert a second expense/invoice below and
    // re-reserve the same loan deduction a second time.
    if (record.status !== "pending") {
      throw new Error(`This payroll record is already ${record.status} — cannot approve again.`);
    }

    assertPeriodHasElapsed(period);

    // 2. Deduct any active salary advance (employee_loans — issued via
    // /admin/hr/payroll/loans, which already lists drivers as eligible
    // employees) from this payment. Oldest-first, same order as the general
    // HR payroll engine (src/lib/finance/payroll/engine.ts), and capped so
    // the deduction can never exceed what's actually being paid this period.
    const { data: activeLoans, error: loansErr } = await supabaseAdmin
      .from("employee_loans")
      .select("id, installment_amount, outstanding_balance")
      .eq("employee_id", record.driver_id)
      .eq("status", "active")
      .gt("outstanding_balance", 0)
      .order("created_at", { ascending: true });
    if (loansErr) console.error("Failed to check for active salary advances:", loansErr);

    // employee_loans.outstanding_balance is deliberately only decremented
    // once a record is actually paid (markPayrollPaidAction) — posting is
    // irreversible, so recovery has to wait until the cash has genuinely
    // gone out. That means another driver_allowances record for the same
    // driver, already approved but not yet paid, has already "claimed" a
    // deduction against this same still-undecremented balance. Without
    // subtracting what's already reserved here, two records approved
    // before either is paid would each independently deduct the full
    // installment against the same balance, and paying both would recover
    // the loan twice as fast as it should — the driver shorted the extra
    // amount. (This narrows the race to "two separate approval actions
    // before either pays" — a true simultaneous double-approval isn't
    // closed without row-level locking, which this per-request server
    // action doesn't have.)
    const { data: reservedRows, error: reservedErr } = await supabaseAdmin
      .from("driver_allowances")
      .select("loan_deductions")
      .eq("driver_id", record.driver_id)
      .eq("status", "approved")
      .neq("id", id);
    if (reservedErr) console.error("Failed to check for already-reserved salary advance deductions:", reservedErr);

    const reservedByLoan = new Map<string, number>();
    for (const row of reservedRows || []) {
      const deductions = (row as any).loan_deductions as { employee_loan_id: string; amount: number }[] | null;
      for (const d of deductions || []) {
        reservedByLoan.set(d.employee_loan_id, (reservedByLoan.get(d.employee_loan_id) || 0) + (Number(d.amount) || 0));
      }
    }

    let loanDeductionAmount = 0;
    const loanDeductions: { employee_loan_id: string; amount: number }[] = [];
    let remaining = Number(record.amount) || 0;
    for (const loan of activeLoans || []) {
      if (remaining <= 0) break;
      const availableBalance = Number(loan.outstanding_balance) - (reservedByLoan.get(loan.id) || 0);
      if (availableBalance <= 0) continue;
      const applied = Math.min(Number(loan.installment_amount), availableBalance, remaining);
      if (applied > 0) {
        loanDeductionAmount += applied;
        loanDeductions.push({ employee_loan_id: loan.id, amount: applied });
        remaining -= applied;
      }
    }

    // 3. Update status in driver_allowances to 'approved'
    const { error: updateErrD } = await supabaseAdmin
      .from("driver_allowances")
      .update({ status: "approved", updated_at: now, loan_deduction_amount: loanDeductionAmount, loan_deductions: loanDeductions })
      .eq("id", id);

    if (updateErrD) throw updateErrD;

    // 4. Create financial expense, mapped to a real COA account so it
    // doesn't show "Unmapped" in Expenses/Reconciliation. "Staff Costs"
    // matched nothing in EXPENSE_CATEGORY_COA_MAP (chart-of-accounts-
    // service.ts) — its keys are 'salaries'/'fuel'/etc, not this label —
    // and the category-lookup path is a fallback anyway; account_code is
    // authoritative when set directly (expenses/page.tsx already checks it
    // first). Manual payroll (base salary) and trip/per-diem allowances are
    // genuinely different cost lines in this chart, not one "Staff Costs"
    // bucket: Driver Salaries (5102) vs Driver Allowances Per Diem (5008).
    const workerName = record.driver_name || "Employee";
    const isBasePayroll = record.type === "payroll";
    const desc = `Payroll (${period}): ${workerName} - Salary: TZS ${baseSalary.toLocaleString()}, Allowances: TZS ${allowances.toLocaleString()}, Deductions: TZS ${deductions.toLocaleString()}`;

    const { data: expense, error: expErr } = await supabaseAdmin
      .from("expenses")
      .insert({
        type: "allowance",
        amount: record.amount,
        description: desc,
        driver_id: record.driver_id,
        employee_id: employeeIdText,
        category: isBasePayroll ? "Driver Salaries" : "Driver Allowances",
        account_code: isBasePayroll ? "5102" : "5008",
        status: "approved",
        approved_by: approver.id,
        created_at: now
      })
      .select()
      .single();

    if (expErr) {
      console.error("Failed to create expense entry:", expErr);
    }

    // 5. Create Payable Invoice (Bill for payment processing)
    const { error: invErr } = await supabaseAdmin
      .from("invoices")
      .insert({
        invoice_number: `PAY-${record.id.substring(0, 8).toUpperCase()}`,
        customer_name: workerName,
        amount: record.amount,
        due_date: now.split("T")[0],
        status: "pending",
        type: "payable",
        linked_expense: expense?.id || null,
        employee_id: employeeIdText,
        description: `Payroll invoice for ${workerName} - Period: ${period}`
      });

    if (invErr) {
      console.error("Failed to create payable invoice:", invErr);
    }

    // 6. Create Notification for the Employee
    try {
      await supabaseAdmin
        .from("notifications")
        .insert({
          user_id: record.driver_id,
          category: "general",
          title: "Payroll Approved",
          message: `Your payroll for ${period} of TZS ${record.amount.toLocaleString()} has been approved and sent for payment.`,
          severity: "success",
          created_at: now
        });
    } catch (notifErr) {
      console.error("Failed to send notification:", notifErr);
    }

    return { success: true, loanDeductionAmount };
  } catch (error: any) {
    console.error("Failed to approve payroll record:", error);
    return { success: false, error: error.message || "Failed to approve payroll record" };
  }
}

/**
 * Marks an already-approved payroll record as paid (disbursed) and closes
 * the loop into Finance: without this, approval alone never touches
 * `invoices.paid_at`, so the payroll expense can never surface in Bank
 * Reconciliation's book-entries panel (that query requires paid_at set) or
 * in the Executive Summary's "paid" revenue/expense figures — the linkage
 * approvePayrollRecordAction sets up (expense + payable invoice) was a dead
 * end without this step. Finds the invoice via the same deterministic
 * `PAY-{id}` number approvePayrollRecordAction always uses, so no new
 * column/schema change is needed to relate them.
 */
export async function markPayrollPaidAction(id: string, accessToken: string, bankAccountId?: string) {
  try {
    const { admin: supabaseAdmin } = await requireRole(accessToken, PAYROLL_ROLES);
    const now = new Date().toISOString();

    const { data: record, error: fetchErr } = await supabaseAdmin
      .from("driver_allowances")
      .select("id, driver_id, driver_name, amount, status, loan_deduction_amount, loan_deductions")
      .eq("id", id)
      .single();

    if (fetchErr || !record) {
      throw new Error("Payroll record not found: " + (fetchErr?.message || "Unknown error"));
    }
    if (record.status !== "approved") {
      throw new Error("Only approved payroll can be marked as paid.");
    }

    // Net of any active salary advance recovered this period (computed at
    // approval time — see approvePayrollRecordAction). The expense/invoice
    // stay at the full gross amount; only the actual cash disbursed shrinks,
    // since the advance's cash already left the business when it was issued.
    const loanDeductionAmount = Number((record as any).loan_deduction_amount) || 0;
    const netPayAmount = Math.max(0, Number(record.amount) - loanDeductionAmount);

    // Debit the bank account BEFORE flipping status — this is the same bug
    // class as expenses (see runSideEffects note in src/lib/workflow/engine.ts):
    // marking something "paid" is meaningless if no bank_accounts row is
    // ever debited. driver_allowances is always inserted with currency
    // "TZS" (see savePayrollAction above), so that's the account to debit.
    const currency = (record as any).currency || "TZS";
    let payingAccountId: string;

    // An explicit choice (the account picker on Mark Paid, or a
    // pre-selected driver_allowances.bank_account_id) beats guessing — see
    // 115_driver_allowances_bank_account_id.sql. Falling back to "the one
    // active account in this currency" only when nothing was chosen, same
    // as the expense flow in lib/workflow/engine.ts.
    if (bankAccountId) {
      const { data: chosen, error: chosenErr } = await supabaseAdmin
        .from("bank_accounts")
        .select("id, currency, is_active")
        .eq("id", bankAccountId)
        .maybeSingle();
      if (chosenErr) {
        throw new Error(`Could not look up the chosen bank account: ${chosenErr.message}`);
      }
      if (!chosen || !chosen.is_active) {
        throw new Error("The chosen account is no longer active.");
      }
      if (chosen.currency !== currency) {
        throw new Error(`The chosen account is ${chosen.currency}, but this payroll record is ${currency}.`);
      }
      payingAccountId = chosen.id;
    } else {
      const { data: accounts, error: acctErr } = await supabaseAdmin
        .from("bank_accounts")
        .select("id")
        .eq("currency", currency)
        .eq("is_active", true);
      if (acctErr) {
        throw new Error(`Could not look up ${currency} bank accounts: ${acctErr.message}`);
      }
      if (!accounts || accounts.length !== 1) {
        throw new Error(
          accounts && accounts.length > 1
            ? `More than one active ${currency} bank account exists — choose which one paid it.`
            : `No active ${currency} bank account found to pay this payroll record from.`,
        );
      }
      payingAccountId = accounts[0].id;
    }
    // Skip the bank transaction entirely when the advance deduction covers
    // the whole payment — a zero-value withdrawal is noise, not a real
    // disbursement, and some post_bank_transaction implementations reject
    // a zero amount outright.
    if (netPayAmount > 0) {
      const { error: txError } = await supabaseAdmin.rpc("post_bank_transaction", {
        p_bank_account_id: payingAccountId,
        p_amount: netPayAmount,
        p_direction: "out",
        p_transaction_type: "withdrawal",
        p_currency: currency,
        p_description:
          loanDeductionAmount > 0
            ? `Payroll disbursement: ${record.driver_name || "Employee"} (net of ${loanDeductionAmount.toLocaleString()} advance recovery)`
            : `Payroll disbursement: ${record.driver_name || "Employee"}`,
        p_reference_type: "payroll",
        p_reference_id: id,
        p_idempotency_key: crypto.randomUUID(),
      });
      if (txError) {
        throw new Error(`Bank account was not debited: ${txError.message}`);
      }
    }

    // Now that payment has actually cleared, recover the advance for real —
    // mirrors postPayrollPeriod's "only decrement outstanding_balance once
    // payment is irreversible" pattern in src/lib/finance/payroll/engine.ts.
    for (const applied of ((record as any).loan_deductions as { employee_loan_id: string; amount: number }[]) || []) {
      const { data: loan, error: loanFetchErr } = await supabaseAdmin
        .from("employee_loans")
        .select("outstanding_balance")
        .eq("id", applied.employee_loan_id)
        .maybeSingle();
      if (loanFetchErr || !loan) {
        console.error(`Failed to load salary advance ${applied.employee_loan_id} to recover it:`, loanFetchErr);
        continue;
      }
      const newBalance = Math.max(0, Number(loan.outstanding_balance) - applied.amount);
      const { error: loanUpdateErr } = await supabaseAdmin
        .from("employee_loans")
        .update({ outstanding_balance: newBalance, status: newBalance <= 0 ? "completed" : "active", updated_at: now })
        .eq("id", applied.employee_loan_id);
      if (loanUpdateErr) console.error(`Failed to recover salary advance ${applied.employee_loan_id}:`, loanUpdateErr);
    }

    const { error: updateErrD } = await supabaseAdmin
      .from("driver_allowances")
      .update({ status: "paid", updated_at: now })
      .eq("id", id);
    if (updateErrD) throw updateErrD;

    // Locate the payable invoice approvePayrollRecordAction created for this
    // record (deterministic number, so no stored foreign key needed).
    const invoiceNumber = `PAY-${id.substring(0, 8).toUpperCase()}`;
    const { data: invoice, error: invFetchErr } = await supabaseAdmin
      .from("invoices")
      .select("id, linked_expense")
      .eq("invoice_number", invoiceNumber)
      .maybeSingle();

    if (invFetchErr) {
      console.error("Failed to look up payroll invoice:", invFetchErr);
    } else if (invoice) {
      const { error: invUpdateErr } = await supabaseAdmin
        .from("invoices")
        .update({ status: "paid", paid_at: now })
        .eq("id", invoice.id);
      if (invUpdateErr) console.error("Failed to mark payroll invoice paid:", invUpdateErr);

      if (invoice.linked_expense) {
        const { error: expUpdateErr } = await supabaseAdmin
          .from("expenses")
          .update({ status: "paid" })
          .eq("id", invoice.linked_expense);
        if (expUpdateErr) console.error("Failed to mark payroll expense paid:", expUpdateErr);
      }
    } else {
      console.warn(`No payable invoice found for payroll record ${id} (expected ${invoiceNumber}) — approve it first.`);
    }

    try {
      await supabaseAdmin.from("notifications").insert({
        user_id: record.driver_id,
        // notifications has type + module (both NOT NULL), not category/severity:
        // the old columns made every "Payroll Paid" notice fail to save.
        type: "success",
        module: "payroll",
        title: "Payroll Paid",
        message:
          loanDeductionAmount > 0
            ? `Your payroll of TZS ${Number(record.amount).toLocaleString()} has been processed — TZS ${netPayAmount.toLocaleString()} disbursed after TZS ${loanDeductionAmount.toLocaleString()} advance recovery.`
            : `Your payroll of TZS ${Number(record.amount).toLocaleString()} has been disbursed.`,
        read: false,
        created_at: now,
      });
    } catch (notifErr) {
      console.error("Failed to send notification:", notifErr);
    }

    return { success: true };
  } catch (error: any) {
    console.error("Failed to mark payroll record as paid:", error);
    return { success: false, error: error.message || "Failed to mark payroll record as paid" };
  }
}

/** Rejects/Deletes a payroll or allowance record */
export async function rejectPayrollRecordAction(id: string, accessToken: string) {
  try {
    const { admin: supabaseAdmin } = await requireRole(accessToken, PAYROLL_ROLES);
    const now = new Date().toISOString();

    // Update status to rejected
    const { error: errD } = await supabaseAdmin
      .from("driver_allowances")
      .update({ status: "rejected", updated_at: now })
      .eq("id", id);

    if (errD) throw errD;

    return { success: true };
  } catch (error: any) {
    console.error("Failed to reject payroll record:", error);
    return { success: false, error: error.message || "Failed to reject payroll record" };
  }
}

/** Deletes a payroll record from database history completely */
export async function deletePayrollRecordAction(id: string, accessToken: string) {
  try {
    const { admin: supabaseAdmin } = await requireRole(accessToken, PAYROLL_ROLES);

    const { error: errD } = await supabaseAdmin
      .from("driver_allowances")
      .delete()
      .eq("id", id);

    if (errD) throw errD;

    return { success: true };
  } catch (error: any) {
    console.error("Failed to delete payroll record:", error);
    return { success: false, error: error.message || "Failed to delete record" };
  }
}

/** Updates user base salary in profile table */
export async function updateWorkerSalaryAction(userId: string, salary: number) {
  try {
    const supabaseAdmin = getAdminClient();
    const { error } = await supabaseAdmin
      .from("user_profiles")
      .update({ salary, updated_at: new Date().toISOString() })
      .eq("id", userId);

    if (error) throw error;
    return { success: true };
  } catch (error: any) {
    console.error("Failed to update salary:", error);
    return { success: false, error: error.message || "Failed to update salary info" };
  }
}
