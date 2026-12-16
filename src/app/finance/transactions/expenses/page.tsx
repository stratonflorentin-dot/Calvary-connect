"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Receipt, ArrowLeft, RefreshCw, Plus, Trash2, Edit2, TrendingDown, FileText, AlertCircle, CreditCard, Loader2 } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { formatAmount, formatDate } from "@/lib/utils";
import { normalizeCurrency, REPORTING_CURRENCY } from "@/lib/finance/multi-currency";
import { EXPENSE_CATEGORY_COA_MAP } from "@/services/chart-of-accounts-service";
import { isMissingFunction } from "@/lib/finance/customer-payment";

type Expense = {
  id?: string;
  description: string;
  amount: number;
  currency: string;
  date: string;
  category: string;
  vendor: string;
  status: string;
  tax_deductible?: boolean;
  account_code?: string | null;
  // Set when the expense is already in the books (petty cash, payroll):
  // such an expense must never get a supplier bill, or the cost counts twice.
  journal_entry_id?: string | null;
};

// A supplier bill (invoices row, type 'payable') made from an expense.
type SupplierBill = {
  id: string;
  invoice_number: string;
  vendor: string | null;
  customer_name: string | null;
  total_amount: number | null;
  amount: number | null;
  paid_amount: number | null;
  currency: string | null;
  status: string;
  source_expense_id: string;
};

type CostAccount = { code: string; name: string; currency: string | null };
const COST_CATEGORIES = ["COST_OF_SALES", "OPERATING_EXPENSES", "OTHER_EXPENSES", "ASSETS"];

// The default account for an expense: its own account, else its category's,
// in the expense's currency (non-TZS accounts carry a "-USD"-style suffix).
function defaultAccountFor(expense: Pick<Expense, "account_code" | "category" | "currency">, accounts: CostAccount[]): string {
  const cur = normalizeCurrency(expense.currency);
  const ok = (code: string | null | undefined) =>
    !!code && accounts.some((a) => a.code === code && normalizeCurrency(a.currency) === cur);
  if (ok(expense.account_code)) return expense.account_code!;
  const base = EXPENSE_CATEGORY_COA_MAP[expense.category] || EXPENSE_CATEGORY_COA_MAP["other"];
  const code = cur === "TZS" ? base : `${base}-${cur}`;
  return ok(code) ? code : "";
}

export default function ExpensesPage() {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [bills, setBills] = useState<SupplierBill[]>([]);
  // false until migration 156 is run: bills can't be made from expenses yet.
  const [billsReady, setBillsReady] = useState(true);
  const [costAccounts, setCostAccounts] = useState<CostAccount[]>([]);
  const [billing, setBilling] = useState<Expense | null>(null);
  const [billForm, setBillForm] = useState({ account: "", due_date: "" });
  const [modal, setModal] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [autoCreateBill, setAutoCreateBill] = useState(true);

  const [expenseForm, setExpenseForm] = useState({
    description: "",
    amount: "",
    currency: "TZS",
    date: "",
    category: "",
    vendor: "",
    status: "pending",
    tax_deductible: true,
  });

  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);

  const loadExpenses = async () => {
    setLoading(true);
    try {
      const [expensesData, billsData, accountsData] = await Promise.all([
        supabase.from("expenses").select("*").order("date", { ascending: false }),
        supabase
          .from("invoices")
          .select("id, invoice_number, vendor, customer_name, total_amount, amount, paid_amount, currency, status, source_expense_id")
          .eq("type", "payable")
          .not("source_expense_id", "is", null),
        supabase.from("accounts").select("code, name, currency").in("category", COST_CATEGORIES).eq("is_postable", true).order("code"),
      ]);
      if (expensesData.error) throw expensesData.error;

      setExpenses(expensesData.data || []);
      // An error here means invoices.source_expense_id doesn't exist yet.
      setBillsReady(!billsData.error);
      setBills((billsData.data || []) as SupplierBill[]);
      setCostAccounts((accountsData.data || []) as CostAccount[]);
    } catch (err) {
      console.error("Error loading expenses:", err);
      toast({ title: "Error", description: "Failed to load expenses", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadExpenses();
  }, []);

  const saveExpense = async () => {
    if (!expenseForm.description || !expenseForm.amount || !expenseForm.date) {
      toast({ title: "Validation Error", description: "Please fill in all required fields", variant: "destructive" });
      return;
    }

    const linkedBill = editingExpense?.id ? bills.find((b) => b.source_expense_id === editingExpense.id && b.status !== "cancelled") : undefined;
    if (
      linkedBill &&
      (parseFloat(expenseForm.amount) !== Number(editingExpense!.amount) || normalizeCurrency(expenseForm.currency) !== normalizeCurrency(editingExpense!.currency))
    ) {
      toast({
        title: "This expense has a supplier bill",
        description: `Bill ${linkedBill.invoice_number} is already in the books, so its amount and currency can't change here. Adjust the bill instead.`,
        variant: "destructive",
      });
      return;
    }

    setSubmitting(true);
    try {
      const expenseData: Expense = {
        description: expenseForm.description,
        amount: parseFloat(expenseForm.amount),
        currency: expenseForm.currency,
        date: expenseForm.date,
        category: expenseForm.category,
        vendor: expenseForm.vendor,
        status: expenseForm.status,
        tax_deductible: expenseForm.tax_deductible,
      };

      let savedExpense;
      let error;
      if (editingExpense?.id) {
        const result = await supabase.from("expenses").update(expenseData).eq("id", editingExpense.id).select().single();
        error = result.error;
        savedExpense = result.data;
      } else {
        const result = await supabase.from("expenses").insert(expenseData).select().single();
        error = result.error;
        savedExpense = result.data;
      }

      if (error) throw error;

      // Auto-create a supplier bill for a new, unpaid expense with a vendor.
      if (!editingExpense && autoCreateBill && billsReady && expenseForm.vendor && expenseData.status !== "paid") {
        const account = defaultAccountFor(expenseData, costAccounts);
        if (!account) {
          toast({
            variant: "success",
            title: "Expense saved",
            description: `No ${normalizeCurrency(expenseData.currency)} expense account matches "${expenseData.category || "other"}". Use "Create Bill" to pick one.`,
          });
        } else {
          const { error: billError, data: bill } = await createBill(savedExpense, account, expenseForm.date);
          toast(
            billError
              ? { title: "Expense saved, bill not created", description: billError.message, variant: "destructive" }
              : { variant: "success", title: "Expense saved", description: `Supplier bill ${(bill as any)?.invoice_number ?? ""} created and recorded in the books.` },
          );
        }
      } else {
        toast({ variant: "success", title: "Success", description: editingExpense ? "Expense updated" : "Expense saved" });
      }

      await loadExpenses();
      setModal(null);
      setExpenseForm({
        description: "",
        amount: "",
        currency: "TZS",
        date: "",
        category: "",
        vendor: "",
        status: "pending",
        tax_deductible: true,
      });
      setEditingExpense(null);
    } catch (err) {
      console.error("Error saving expense:", err);
      toast({ title: "Error", description: "Failed to save expense", variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  const deleteExpense = async (id: string) => {
    if (!confirm("Are you sure you want to delete this expense?")) return;

    try {
      const { error } = await supabase.from("expenses").delete().eq("id", id);
      if (error) throw error;
      await loadExpenses();
      toast({ variant: "success", title: "Success", description: "Expense deleted" });
    } catch (err) {
      console.error("Error deleting expense:", err);
      toast({ title: "Error", description: "Failed to delete expense", variant: "destructive" });
    }
  };

  const editExpense = (expense: Expense) => {
    setEditingExpense(expense);
    setExpenseForm({
      description: expense.description,
      amount: String(expense.amount),
      currency: expense.currency,
      date: expense.date,
      category: expense.category,
      vendor: expense.vendor,
      status: expense.status,
      tax_deductible: expense.tax_deductible ?? true,
    });
    setModal("expense");
  };

  // Saves a supplier bill for this expense and records its cost in the
  // books (migration 156), in one step on the server.
  const createBill = (expense: Expense, account: string, dueDate: string) =>
    supabase.rpc("create_supplier_bill", {
      p_vendor: expense.vendor,
      p_amount: expense.amount,
      p_currency: normalizeCurrency(expense.currency),
      p_due_date: dueDate || expense.date,
      p_expense_account_code: account,
      p_bill_number: null,
      p_description: expense.description,
      p_category: expense.category || null,
      p_issue_date: expense.date,
      p_source_expense_id: expense.id,
    });

  const openBill = (expense: Expense) => {
    if (!expense.vendor) {
      toast({ title: "Add a vendor first", description: "A supplier bill needs the vendor it's owed to.", variant: "destructive" });
      return;
    }
    if (expense.journal_entry_id) {
      toast({ title: "Already in the books", description: "This expense was paid through petty cash or payroll. A bill would count the cost twice.", variant: "destructive" });
      return;
    }
    setBilling(expense);
    setBillForm({ account: defaultAccountFor(expense, costAccounts), due_date: expense.date });
  };

  const submitBill = async () => {
    if (!billing || !billForm.account) {
      toast({ title: "Choose the expense account", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      const { error, data } = await createBill(billing, billForm.account, billForm.due_date);
      if (error) {
        if (isMissingFunction(error)) throw new Error("Run database migration 156 first (Supabase SQL Editor).");
        throw error;
      }
      setBilling(null);
      await loadExpenses();
      toast({ variant: "success", title: "Supplier bill created", description: `${(data as any)?.invoice_number ?? ""} is recorded in the books. Pay it from Vendor Bills.` });
    } catch (err: any) {
      toast({ title: "Couldn't create the bill", description: err?.message ?? String(err), variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "paid":
        return <Badge className="bg-success/10 text-success border-success/20">Paid</Badge>;
      case "pending":
        return <Badge className="bg-warning/10 text-warning border-warning/20">Pending</Badge>;
      case "approved":
        return <Badge className="bg-primary/10 text-primary border-primary/20">Approved</Badge>;
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  // formatAmount() below has no currency arg, so it always renders these as
  // TZS — filtering to that currency here makes the label true instead of
  // silently blending every currency's expenses into one TZS-labeled number.
  const reportingExpenses = expenses.filter((e) => normalizeCurrency(e.currency) === REPORTING_CURRENCY);
  const totalExpenses = reportingExpenses.reduce((sum, e) => sum + e.amount, 0);
  const paidExpenses = reportingExpenses.filter((e) => e.status === "paid").reduce((sum, e) => sum + e.amount, 0);
  const pendingExpenses = reportingExpenses.filter((e) => e.status === "pending").reduce((sum, e) => sum + e.amount, 0);
  const billFor = (expense: Expense) => bills.find((b) => b.source_expense_id === expense.id && b.status !== "cancelled");
  const linkedToBills = expenses.filter((e) => billFor(e)).length;

  return (
    <div className="min-h-screen bg-background p-6">
      <div className="mb-4 flex items-center justify-between">
        <Button variant="ghost" asChild>
          <Link href="/finance/dashboard">
            <ArrowLeft className="size-4 mr-2" /> Back to Dashboard
          </Link>
        </Button>
        <Button onClick={loadExpenses} disabled={loading}>
          <RefreshCw className={cn("size-4 mr-2", loading && "animate-spin")} /> Refresh
        </Button>
      </div>

      <div className="mb-6">
        <h1 className="text-3xl font-bold text-foreground mb-2">Expense Management</h1>
        <p className="text-muted-foreground">Track expenses and turn supplier expenses into bills that go into the books</p>
      </div>

      <div className="flex items-center gap-4 mb-6">
        <Dialog open={modal === "expense"} onOpenChange={(open) => setModal(open ? "expense" : null)}>
          <DialogTrigger asChild>
            <Button className="gap-2">
              <Plus className="size-4" /> Add Expense
            </Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-[500px] max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editingExpense ? "Edit Expense" : "Add Expense"}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label>Description</Label>
                <Input value={expenseForm.description} onChange={(e) => setExpenseForm({ ...expenseForm, description: e.target.value })} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Amount</Label>
                  <Input type="number" value={expenseForm.amount} onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label>Date</Label>
                  <Input type="date" value={expenseForm.date} onChange={(e) => setExpenseForm({ ...expenseForm, date: e.target.value })} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Category</Label>
                  <Select value={expenseForm.category} onValueChange={(value) => setExpenseForm({ ...expenseForm, category: value })}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="fuel">Fuel</SelectItem>
                      <SelectItem value="maintenance">Maintenance</SelectItem>
                      <SelectItem value="tyre">Tyre</SelectItem>
                      <SelectItem value="insurance">Insurance</SelectItem>
                      <SelectItem value="salary">Salary</SelectItem>
                      <SelectItem value="utilities">Utilities</SelectItem>
                      <SelectItem value="rent">Rent</SelectItem>
                      <SelectItem value="other">Other</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Vendor</Label>
                  <Input value={expenseForm.vendor} onChange={(e) => setExpenseForm({ ...expenseForm, vendor: e.target.value })} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Status</Label>
                  <Select value={expenseForm.status} onValueChange={(value) => setExpenseForm({ ...expenseForm, status: value })}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="pending">Pending</SelectItem>
                      <SelectItem value="approved">Approved</SelectItem>
                      <SelectItem value="paid">Paid</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2 flex items-center pt-6">
                  <input
                    type="checkbox"
                    id="taxDeductible"
                    checked={expenseForm.tax_deductible}
                    onChange={(e) => setExpenseForm({ ...expenseForm, tax_deductible: e.target.checked })}
                    className="mr-2"
                  />
                  <Label htmlFor="taxDeductible">Tax Deductible</Label>
                </div>
              </div>
              {!editingExpense && (
                <div className="flex items-center gap-2 p-3 bg-muted/50 rounded-lg">
                  <input
                    type="checkbox"
                    id="autoCreateBill"
                    checked={autoCreateBill}
                    onChange={(e) => setAutoCreateBill(e.target.checked)}
                    className="mr-2"
                  />
                  <Label htmlFor="autoCreateBill" className="text-sm">
                    Auto-create vendor bill when vendor is specified
                  </Label>
                </div>
              )}
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={() => { setModal(null); setEditingExpense(null); }}>Cancel</Button>
                <Button onClick={saveExpense} disabled={submitting}>
                  {submitting ? "Saving..." : editingExpense ? "Update" : "Save"}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Create supplier bill */}
        <Dialog open={!!billing} onOpenChange={(open) => { if (!open) setBilling(null); }}>
          <DialogContent className="sm:max-w-[500px] max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Create Supplier Bill</DialogTitle>
            </DialogHeader>
            {billing && (
              <div className="space-y-4 py-4">
                <div className="p-3 bg-muted/50 rounded-lg text-sm space-y-1">
                  <p className="font-medium">{billing.description}</p>
                  <p className="text-muted-foreground">Vendor: {billing.vendor}</p>
                  <p className="text-muted-foreground">Amount: {normalizeCurrency(billing.currency)} {formatAmount(billing.amount)}</p>
                </div>
                <div className="space-y-2">
                  <Label>Expense account</Label>
                  <Select value={billForm.account} onValueChange={(v) => setBillForm({ ...billForm, account: v })}>
                    <SelectTrigger><SelectValue placeholder="Choose account" /></SelectTrigger>
                    <SelectContent>
                      {costAccounts
                        .filter((a) => normalizeCurrency(a.currency) === normalizeCurrency(billing.currency))
                        .map((a) => (
                          <SelectItem key={a.code} value={a.code}>{a.code} · {a.name}</SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">The cost is recorded in the books under this account, owed to the vendor.</p>
                </div>
                <div className="space-y-2">
                  <Label>Due date</Label>
                  <Input type="date" value={billForm.due_date} onChange={(e) => setBillForm({ ...billForm, due_date: e.target.value })} />
                </div>
                <div className="flex gap-2 justify-end">
                  <Button variant="outline" onClick={() => setBilling(null)} disabled={submitting}>Cancel</Button>
                  <Button onClick={submitBill} disabled={submitting || !billForm.account}>
                    {submitting ? <Loader2 className="size-4 animate-spin" /> : "Create Bill"}
                  </Button>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>
      </div>

      {/* Summary Cards */}
      <section className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-2">
              <TrendingDown className="size-4 text-destructive" />
              <p className="text-xs font-medium text-muted-foreground uppercase">Total Expenses</p>
            </div>
            <p className="text-2xl font-bold text-destructive">{formatAmount(totalExpenses)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-2">
              <Receipt className="size-4 text-success" />
              <p className="text-xs font-medium text-muted-foreground uppercase">Paid</p>
            </div>
            <p className="text-2xl font-bold text-success">{formatAmount(paidExpenses)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-2">
              <AlertCircle className="size-4 text-warning" />
              <p className="text-xs font-medium text-muted-foreground uppercase">Pending</p>
            </div>
            <p className="text-2xl font-bold text-warning">{formatAmount(pendingExpenses)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-2 mb-2">
              <FileText className="size-4 text-primary" />
              <p className="text-xs font-medium text-muted-foreground uppercase">Linked to Bills</p>
            </div>
            <p className="text-2xl font-bold text-primary">{linkedToBills}</p>
          </CardContent>
        </Card>
      </section>

      {/* Expenses Table */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Receipt className="size-5" /> Expense Records
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Vendor</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Tax Deductible</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead>Vendor Bill</TableHead>
                  <TableHead>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {expenses.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center text-muted-foreground">
                      No expenses found
                    </TableCell>
                  </TableRow>
                ) : (
                  expenses.map((expense) => {
                    const bill = billFor(expense);
                    return (
                      <TableRow key={expense.id}>
                        <TableCell>{formatDate(expense.date)}</TableCell>
                        <TableCell>{expense.description}</TableCell>
                        <TableCell>
                          <Badge variant="outline">{expense.category}</Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground">{expense.vendor || "-"}</TableCell>
                        <TableCell>{getStatusBadge(expense.status)}</TableCell>
                        <TableCell>
                          {expense.tax_deductible ? (
                            <Badge className="bg-success/10 text-success border-success/20">Yes</Badge>
                          ) : (
                            <Badge variant="outline">No</Badge>
                          )}
                        </TableCell>
                        <TableCell className="font-medium text-destructive">{formatAmount(expense.amount)}</TableCell>
                        <TableCell>
                          {bill ? (
                            <div className="flex items-center gap-2">
                              <Badge className="bg-primary/10 text-primary border-primary/20">
                                {bill.invoice_number}
                              </Badge>
                              {bill.status !== "paid" && (
                                <Button variant="ghost" size="sm" asChild className="text-xs h-7" title="Pay on the Vendor Bills page">
                                  <Link href="/finance/invoicing/vendor-bills">
                                    <CreditCard className="size-3 mr-1" /> Pay
                                  </Link>
                                </Button>
                              )}
                            </div>
                          ) : expense.vendor && billsReady && !expense.journal_entry_id && expense.status !== "paid" ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openBill(expense)}
                              className="text-xs h-7"
                            >
                              Create Bill
                            </Button>
                          ) : expense.journal_entry_id ? (
                            <span className="text-muted-foreground text-xs">In books</span>
                          ) : (
                            <span className="text-muted-foreground text-xs">-</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-2">
                            <Button variant="ghost" size="sm" onClick={() => editExpense(expense)}>
                              <Edit2 className="size-4" />
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => deleteExpense(expense.id!)}>
                              <Trash2 className="size-4 text-destructive" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
