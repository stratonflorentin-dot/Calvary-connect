"use client";

import { useEffect, useCallback } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useSupabase } from "@/components/supabase-provider";
import { useRole } from "@/hooks/use-role";
import { UserRole } from "@/types/roles";
import { isValidRole, normalizeRole } from "@/lib/user-role-utils";
import { DRIVER_ROUTE_CONFIG } from "@/lib/driver-routes";
import { getEffectiveAllowedRoles } from "@/lib/route-overrides-store";
import {
  Briefcase,
  BarChart2,
  Building2,
  Users,
  CalendarDays,
  FileText,
  Ship,
  Globe,
} from "lucide-react";

/** Every authenticated role can open the home dashboard and profile. */
const ALL_APP_ROLES: UserRole[] = [
  "CEO",
  "ADMIN",
  "OPERATOR",
  "DRIVER",
  "MECHANIC",
  "ACCOUNTANT",
  "HR",
  "SALESMAN",
  "WAREHOUSE_STAFF",
  "CASHIER",
];

export interface RouteConfig {
  path: string;
  label: string;
  allowedRoles: UserRole[];
  defaultRedirect?: string;
  icon?: any;
  category?: "dashboard" | "sales" | "logistics" | "fleet" | "inventory" | "finance" | "reports" | "people" | "system";
  showInNavigation?: boolean;
  /**
   * Roles that get this route in their own sidebar even though
   * showInNavigation is false. For pages most roles reach through a hub (the
   * Finance Overview quick-links) but one role can't open that hub, e.g. the
   * cashier and Cash Requests.
   */
  navRoles?: UserRole[];
}

export const NAVIGATION_CATEGORY_ORDER: NonNullable<RouteConfig["category"]>[] = [
  "dashboard",
  "sales",
  "logistics",
  "fleet",
  "inventory",
  "finance",
  "reports",
  "people",
  "system",
];

export const NAVIGATION_CATEGORY_LABELS: Record<NonNullable<RouteConfig["category"]>, string> = {
  dashboard: "Command",
  sales: "Sales",
  logistics: "Dispatch",
  fleet: "Fleet",
  inventory: "Inventory",
  finance: "Finance",
  reports: "Reports",
  people: "People",
  system: "System",
};

// Central route configuration
export const ROUTE_CONFIG: RouteConfig[] = [
  {
    path: "/",
    label: "Dashboard",
    allowedRoles: [...ALL_APP_ROLES],
    category: "dashboard",
  },
  // --- Sales ---
  {
    path: "/sales",
    label: "Sales Pipelines",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "ACCOUNTANT", "SALESMAN"],
    icon: Briefcase,
    category: "sales",
  },
  {
    path: "/website",
    label: "Website",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN", "OPERATOR", "ACCOUNTANT"],
    icon: Globe,
    category: "sales",
  },
  {
    path: "/customers",
    label: "Customers",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN", "ACCOUNTANT"],
    icon: Building2,
    category: "sales",
  },
  {
    path: "/customers/[id]",
    label: "Customer Details",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN", "ACCOUNTANT"],
    showInNavigation: false,
  },
  {
    path: "/quotations",
    label: "Quotations",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN", "OPERATOR", "ACCOUNTANT"],
    icon: FileText,
    category: "sales",
  },
  {
    path: "/quotations/new",
    label: "New Quotation",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN"],
    showInNavigation: false,
  },
  {
    path: "/quotations/[id]",
    label: "Quotation Details",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN", "OPERATOR", "ACCOUNTANT"],
    showInNavigation: false,
  },
  {
    path: "/email",
    label: "Client Email",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN", "ACCOUNTANT"],
    category: "sales",
  },
  // --- Shipments ---
  {
    path: "/trips",
    label: "Trips",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "SALESMAN"],
    category: "logistics",
  },
  {
    path: "/dispatch",
    label: "Dispatch Board",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR"],
    category: "logistics",
  },
  {
    path: "/chat",
    label: "Internal Chat",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "DRIVER", "MECHANIC", "ACCOUNTANT", "HR", "CASHIER"],
    category: "logistics",
  },
  {
    path: "/route-optimizer",
    label: "Route Optimizer",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR"],
    category: "logistics",
  },
  {
    path: "/trip-history",
    label: "Trip History",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "ACCOUNTANT", "SALESMAN"],
    category: "logistics",
  },
  {
    path: "/bookings",
    label: "Bookings",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "SALESMAN", "ACCOUNTANT"],
    icon: CalendarDays,
    category: "logistics",
  },
  {
    path: "/shipments",
    label: "Shipments",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "SALESMAN", "ACCOUNTANT"],
    icon: Ship,
    category: "logistics",
  },
  {
    path: "/shipments/[id]",
    label: "Shipment Details",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "SALESMAN", "ACCOUNTANT"],
    showInNavigation: false,
  },
  {
    path: "/map",
    label: "Live Fleet Map",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "HR"],
    category: "logistics",
  },
  {
    path: "/track",
    label: "Customer Tracking",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "SALESMAN", "ACCOUNTANT"],
    category: "logistics",
  },
  // --- Fleet & Assets ---
  {
    path: "/fleet",
    label: "Vehicles",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "MECHANIC"],
    category: "fleet",
  },
  {
    path: "/fleet/compliance",
    label: "Vehicle Compliance",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "MECHANIC"],
    category: "fleet",
  },
  {
    path: "/fleet/fines",
    label: "Traffic Fines",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "ACCOUNTANT", "HR"],
    category: "fleet",
  },
  {
    path: "/fleet/fuel-anomalies",
    label: "Fuel Fraud Alerts",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "ACCOUNTANT"],
    category: "fleet",
  },
  {
    path: "/fuel",
    label: "Fuel Management",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "ACCOUNTANT", "MECHANIC"],
    category: "fleet",
  },
  {
    path: "/service-requests",
    label: "Service Requests",
    allowedRoles: ["CEO", "ADMIN", "MECHANIC", "OPERATOR", "DRIVER"],
    category: "fleet",
  },
  {
    path: "/maintenance",
    label: "Maintenance Records",
    allowedRoles: ["CEO", "ADMIN", "MECHANIC", "OPERATOR", "DRIVER"],
    category: "fleet",
  },
  // --- Inventory ---
  {
    path: "/inventory",
    label: "Stock Items",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "MECHANIC", "WAREHOUSE_STAFF"],
    category: "inventory",
  },
  {
    path: "/parts-requests",
    label: "Parts Requests",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "MECHANIC", "WAREHOUSE_STAFF", "DRIVER"],
    category: "inventory",
  },
  {
    path: "/suppliers",
    label: "Suppliers",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "ACCOUNTANT"],
    category: "inventory",
  },
  {
    path: "/purchase-orders",
    label: "Purchase Orders",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "ACCOUNTANT", "MECHANIC"],
    category: "inventory",
  },
  {
    path: "/fuel-approvals",
    label: "Fuel Approvals",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "MECHANIC"],
    category: "fleet",
  },
  {
    path: "/approvals",
    label: "Approvals Inbox",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "ACCOUNTANT", "MECHANIC"],
    category: "dashboard",
  },

  // --- ERP Accounting & Finance ---
  {
    path: "/finance",
    label: "Finance Overview",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
  },
  // Accounting
  {
    path: "/finance/accounting/chart-of-accounts",
    label: "Chart of Accounts",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false, // Will be shown in finance submenu
  },
  {
    path: "/finance/accounting/journal-entries",
    label: "Journal Entries",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "CASHIER"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/accounting/general-ledger",
    label: "General Ledger",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/accounting/trial-balance",
    label: "Trial Balance",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/budgets",
    label: "Budgets",
    allowedRoles: ["CEO", "ADMIN", "HR", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false, // shown in finance quick-links, like chart-of-accounts
  },
  {
    path: "/finance/petty-cash",
    label: "Petty Cash",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "CASHIER"],
    category: "finance",
    // Visible directly in the sidebar (unlike the other finance sub-pages,
    // which hide behind the Finance Overview quick-links grid) — CASHIER
    // isn't in Finance Overview's allowedRoles, so that grid is never
    // reachable for them; this is their only way to find this page.
  },
  {
    path: "/finance/cash-requests",
    label: "Cash Requests",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "ACCOUNTANT", "HR", "MECHANIC", "DRIVER", "SALESMAN", "WAREHOUSE_STAFF", "CASHIER"],
    category: "finance",
    showInNavigation: false, // shown in finance quick-links; any employee can raise one, so allowedRoles is broad
    // The cashier pays approved requests out but can't open Finance Overview,
    // so it sits in their sidebar next to Petty Cash.
    navRoles: ["CASHIER"],
  },
  {
    path: "/finance/accounting/day-end-closings",
    label: "Day-End Closings",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false, // shown in finance quick-links, like chart-of-accounts
  },
  {
    path: "/finance/accounting/vehicle-loans",
    label: "Vehicle Loans",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false, // shown in finance quick-links, like chart-of-accounts
  },
  {
    path: "/finance/reports/trial-balance",
    label: "Trial Balance",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "reports",
  },
  {
    path: "/finance/reports/aging-report",
    label: "Aging Report",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "reports",
  },
  {
    path: "/finance/reports/statement-of-accounts",
    label: "Statement of Accounts",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "reports",
  },
  {
    path: "/finance/reports/tax-reports",
    label: "Tax Reports (VAT/WHT)",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "reports",
  },
  {
    path: "/finance/accounting/fx-rates",
    label: "FX Rates",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
  },
  {
    path: "/settings",
    label: "System Settings",
    allowedRoles: ["CEO", "ADMIN"],
    category: "system",
  },
  // Receivables
  {
    path: "/finance/invoicing/customer-invoices",
    label: "Customer Invoices",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/invoicing/proforma-invoices",
    label: "Proforma Invoices",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/invoicing/proforma-invoices/new",
    label: "New Proforma Invoice",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/invoicing/proforma-invoices/[id]",
    label: "Proforma Invoice Detail",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/invoicing/customer-invoices/[id]",
    label: "Invoice Detail",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/invoicing/credit-notes",
    label: "Credit Notes",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/transactions/payments",
    label: "Payments",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  // Payables
  {
    path: "/finance/invoicing/vendor-bills",
    label: "Vendor Bills",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/transactions/expenses",
    label: "Expense Transactions",
    // OPERATOR/HR added when /expenses (their only other expense-creation
    // door, and a raw-insert path expenses_write RLS already didn't grant
    // them anyway) became a read-only register.
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "OPERATOR", "HR"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/transactions/bank-transactions",
    label: "Bank Transactions",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  // Treasury & Banking
  {
    path: "/finance/banking/bank-accounts",
    label: "Bank Accounts",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/banking/bank-statements",
    label: "Bank Statements",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/banking/bank-transfers",
    label: "Transfer History",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/banking/bank-statements/new",
    label: "New Bank Statement",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/banking/bank-statements/[id]",
    label: "Bank Statement Detail",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/banking/bank-reconciliation",
    label: "Bank Reconciliation",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  // Financial Reports
  {
    path: "/finance/reports/trip-profitability",
    label: "Trip Profitability",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/reports/profit-loss",
    label: "Profit & Loss",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/reports/balance-sheet",
    label: "Balance Sheet",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/reports/cash-flow",
    label: "Cash Flow",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/reports/revenue-analysis",
    label: "Revenue Analysis",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/reports/expense-analysis",
    label: "Expense Analysis",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/fleet-finance/vehicle-profitability",
    label: "Vehicle Profitability",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/fleet-finance/route-profitability",
    label: "Route Profitability",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/fleet-finance/fuel-costs",
    label: "Fuel Costs",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/fleet-finance/maintenance-costs",
    label: "Maintenance Costs",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/reports/reconciliation",
    label: "COA Reconciliation",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  // Expenses & Income (existing)
  {
    path: "/expenses",
    label: "Expense Tracking",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "OPERATOR", "HR"],
    category: "finance",
  },
  {
    path: "/expenses/bulk",
    label: "Bulk Expenses",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "OPERATOR", "HR"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/accountant/expenses",
    label: "Expense Approval",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/transactions/revenue",
    label: "Revenue Tracking",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "SALESMAN"],
    category: "finance",
  },
  // --- Reports ---
  {
    path: "/reports",
    label: "Financial Reports",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "HR"],
    icon: BarChart2,
    category: "reports",
  },
  {
    path: "/admin/reports/fleet/driver-performance",
    label: "Driver Performance",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "HR"],
    category: "reports",
  },
  {
    path: "/admin/reports/fleet/route-profitability",
    label: "Route Profitability",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "HR"],
    category: "reports",
  },
  {
    path: "/admin/reports/fleet/fuel",
    label: "Fuel Consumption",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "HR"],
    category: "reports",
  },
  {
    path: "/admin/reports/fleet/fuel-per-trip",
    label: "Fuel Per Trip",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "HR"],
    category: "reports",
  },
  {
    path: "/admin/reports/fleet/revenue-by-vehicle",
    label: "Vehicle Revenue",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "HR"],
    category: "reports",
  },

  // --- HR ---
  {
    path: "/users",
    label: "All Employees",
    allowedRoles: ["CEO", "ADMIN", "HR"],
    category: "people",
  },
  {
    path: "/drivers",
    label: "Driver Management",
    allowedRoles: ["CEO", "ADMIN", "HR", "OPERATOR"],
    category: "people",
  },
  {
    path: "/allowances",
    label: "Payroll",
    allowedRoles: ["CEO", "ADMIN", "HR", "ACCOUNTANT"],
    category: "people",
  },
  {
    path: "/admin/hr/payroll/statutory",
    label: "Statutory Reports",
    allowedRoles: ["CEO", "ADMIN", "HR", "ACCOUNTANT"],
    category: "people",
  },
  {
    path: "/admin/hr/payroll/loans",
    label: "Employee Loans",
    allowedRoles: ["CEO", "ADMIN", "HR", "ACCOUNTANT"],
    category: "people",
    showInNavigation: false,
  },
  {
    path: "/admin/hr/payroll/overtime",
    label: "Overtime",
    allowedRoles: ["CEO", "ADMIN", "HR", "ACCOUNTANT"],
    category: "people",
    showInNavigation: false,
  },
  {
    path: "/hr/leave",
    label: "Leave",
    allowedRoles: ["CEO", "ADMIN", "HR", "OPERATOR", "MECHANIC", "ACCOUNTANT", "DRIVER", "SALESMAN", "WAREHOUSE_STAFF", "CASHIER"],
    category: "people",
  },
  {
    path: "/hr/meetings",
    label: "Meetings",
    allowedRoles: ["CEO", "ADMIN", "HR"],
    category: "people",
  },
  {
    path: "/hr/insurance",
    label: "Insurance",
    allowedRoles: ["CEO", "ADMIN", "HR", "OPERATOR", "ACCOUNTANT"],
    category: "people",
  },
  {
    path: "/hr/disciplinary",
    label: "Disciplinary Cases",
    allowedRoles: ["CEO", "ADMIN", "HR"],
    category: "people",
  },
  {
    path: "/hr/separation",
    label: "Separation & Exit",
    allowedRoles: ["CEO", "ADMIN", "HR", "ACCOUNTANT"],
    category: "people",
  },
  {
    path: "/hr/performance-reviews",
    label: "Performance Reviews",
    allowedRoles: ["CEO", "ADMIN", "HR"],
    category: "people",
  },
  {
    path: "/hr/my-hr",
    label: "My HR Records",
    allowedRoles: ["CEO", "ADMIN", "HR", "OPERATOR", "MECHANIC", "ACCOUNTANT", "DRIVER", "SALESMAN", "WAREHOUSE_STAFF", "CASHIER"],
    category: "people",
  },
  {
    path: "/admin/hr/driver-compliance",
    label: "Driver Compliance",
    allowedRoles: ["CEO", "ADMIN", "HR", "OPERATOR"],
    category: "people",
  },
  {
    path: "/hr/insurance/add",
    label: "New Insurance",
    allowedRoles: ["CEO", "ADMIN", "HR", "OPERATOR", "ACCOUNTANT"],
    showInNavigation: false,
  },
  {
    path: "/hr/insurance/bulk-import",
    label: "Bulk Insurance Import",
    allowedRoles: ["CEO", "ADMIN", "HR", "OPERATOR", "ACCOUNTANT"],
    showInNavigation: false,
  },
  {
    path: "/hr/insurance/[id]",
    label: "Insurance Details",
    allowedRoles: ["CEO", "ADMIN", "HR", "OPERATOR", "ACCOUNTANT"],
    showInNavigation: false,
  },

  // --- Settings ---
  {
    path: "https://logipro.milelepower.co.tz/",
    label: "LogiPRO (Legacy)",
    allowedRoles: [...ALL_APP_ROLES],
    category: "system",
    showInNavigation: false,
  },
  {
    path: "/audit",
    label: "Audit Trail",
    allowedRoles: ["CEO", "ADMIN"],
    category: "system",
  },
  {
    path: "/admin/receipts",
    label: "Receipts & Storage",
    allowedRoles: ["CEO", "ADMIN"],
    category: "system",
  },
  {
    path: "/ai-insights",
    label: "AI Operations",
    allowedRoles: ["CEO", "ADMIN"],
    category: "system",
  },
  {
    path: "/company-ai",
    label: "Company AI",
    allowedRoles: ["CEO", "ADMIN"],
    category: "system",
  },

  // --- Driver Specific (Hidden from Sidebar Main Menu) ---
  {
    path: "/driver/trips",
    label: "My Trips",
    allowedRoles: ["DRIVER"],
    showInNavigation: false,
  },
  {
    path: "/proof",
    label: "Proof of Delivery",
    allowedRoles: ["DRIVER"],
    showInNavigation: false,
  },
  {
    path: "/driver/fuel",
    label: "Fuel Log",
    allowedRoles: ["DRIVER"],
    showInNavigation: false,
  },
  {
    path: "/driver/expenses",
    label: "My Expenses",
    allowedRoles: ["DRIVER"],
    showInNavigation: false,
  },
  {
    path: "/driver/profile",
    label: "Driver Profile",
    allowedRoles: ["DRIVER"],
    showInNavigation: false,
  },
  {
    path: "/driver/maintenance",
    label: "Report Issue",
    allowedRoles: ["DRIVER"],
    showInNavigation: false,
  },

  // --- Profile & Shared ---
  {
    path: "/notifications",
    label: "Notifications",
    allowedRoles: [...ALL_APP_ROLES],
    category: "system",
  },
  {
    path: "/profile",
    label: "My Profile",
    allowedRoles: [...ALL_APP_ROLES],
    category: "system",
  },

  // --- Added by audit: these pages existed with no ROUTE_CONFIG entry at
  // all. useRouteGuard() currently isn't invoked anywhere (a separate,
  // bigger gap — see the comment on that function), so this had no live
  // access-control effect yet, but getMenuByRole/getNavigationMenuByRole
  // silently couldn't build nav links for any of them either, and any
  // future wiring-up of useRouteGuard would otherwise have locked every
  // non-CEO/ADMIN role out of pages built for them (checkAccess treats "no
  // matching route" as deny). Roles below match each page's own inline
  // role check where one exists, or the closest sibling route's roles.
  {
    path: "/admin/contracts",
    label: "Contracts",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN"],
    category: "sales",
  },
  {
    path: "/admin/contracts/new",
    label: "New Contract",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN"],
    showInNavigation: false,
  },
  {
    path: "/admin/contracts/[id]",
    label: "Contract Details",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN"],
    showInNavigation: false,
  },
  {
    path: "/admin/contracts/[id]/edit",
    label: "Edit Contract",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN"],
    showInNavigation: false,
  },
  {
    path: "/admin/contracts/[id]/sign-client",
    label: "Client Signature",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN"],
    showInNavigation: false,
  },
  {
    path: "/admin/contracts/[id]/sign-transporter",
    label: "Transporter Countersignature",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN"],
    showInNavigation: false,
  },
  {
    path: "/admin/contracts/[id]/upload-pdf",
    label: "Upload Signed PDF",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN"],
    showInNavigation: false,
  },
  {
    path: "/admin/hr/payroll/run",
    label: "Run Payroll",
    allowedRoles: ["CEO", "ADMIN", "HR", "ACCOUNTANT"],
    category: "people",
    showInNavigation: false,
  },
  {
    path: "/admin/reports/fleet/trip-cost-variance",
    label: "Trip Cost Variance",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "HR"],
    category: "reports",
  },
  {
    path: "/admin/settings",
    label: "Settings",
    allowedRoles: ["CEO", "ADMIN"],
    category: "system",
    showInNavigation: false,
  },
  {
    path: "/dashboard",
    label: "Operational Finance",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "OPERATOR"],
    category: "dashboard",
    showInNavigation: false,
  },
  {
    path: "/design-system",
    label: "Design System",
    allowedRoles: ["CEO", "ADMIN"],
    category: "system",
    showInNavigation: false,
  },
  {
    path: "/expenses/categories",
    label: "Expense Categories",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/cfo-dashboard",
    label: "CFO Dashboard",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/dashboard",
    label: "Finance Dashboard",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/income",
    label: "Income",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/reports",
    label: "Financial Reports",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
  },
  {
    path: "/fleet/fuel-anomalies/rules",
    label: "Fuel Anomaly Rules",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR"],
    category: "fleet",
    showInNavigation: false,
  },
  {
    path: "/hr",
    label: "HR Hub",
    allowedRoles: ["CEO", "ADMIN", "HR"],
    category: "people",
  },
  {
    path: "/hr/meetings/new",
    label: "New Meeting",
    allowedRoles: ["CEO", "ADMIN", "HR"],
    showInNavigation: false,
  },
  {
    path: "/income",
    label: "Income (Legacy)",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/landing",
    label: "Landing",
    allowedRoles: [...ALL_APP_ROLES],
    showInNavigation: false,
  },
  {
    path: "/maintenance/new",
    label: "New Maintenance Record",
    allowedRoles: ["CEO", "ADMIN", "MECHANIC", "OPERATOR", "DRIVER"],
    category: "fleet",
    showInNavigation: false,
  },
  {
    path: "/management",
    label: "Management Dashboard",
    allowedRoles: ["CEO", "ADMIN"],
    category: "dashboard",
    showInNavigation: false,
  },
  {
    path: "/mobile-dashboard",
    label: "Field Operations Terminal",
    allowedRoles: ["CEO", "ADMIN", "DRIVER"],
    showInNavigation: false,
  },
  {
    path: "/monthly-report",
    label: "Monthly Report",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/operations/dashboard",
    label: "Operations Dashboard",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR"],
    category: "logistics",
  },
  {
    path: "/operations/pod",
    label: "Proof of Delivery",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "DRIVER"],
    category: "logistics",
  },
  {
    path: "/q/[token]",
    label: "Shared Quotation",
    allowedRoles: [...ALL_APP_ROLES],
    showInNavigation: false,
  },
  {
    path: "/report",
    label: "Maintenance Report",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "MECHANIC", "DRIVER"],
    category: "fleet",
    showInNavigation: false,
  },
  {
    path: "/sales/dashboard",
    label: "Sales Dashboard",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "ACCOUNTANT", "SALESMAN"],
    category: "sales",
  },
  {
    path: "/sales/leads",
    label: "Leads",
    allowedRoles: ["CEO", "ADMIN", "SALESMAN"],
    category: "sales",
  },
  {
    path: "/spare-parts",
    label: "Spare Parts",
    allowedRoles: ["CEO", "ADMIN", "MECHANIC", "OPERATOR", "WAREHOUSE_STAFF"],
    category: "inventory",
    showInNavigation: false,
  },
  {
    path: "/truck-history",
    label: "Truck History",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "MECHANIC"],
    category: "fleet",
  },
  {
    path: "/fleet/vehicles/[id]",
    label: "Vehicle Details",
    allowedRoles: ["CEO", "ADMIN", "OPERATOR", "MECHANIC"],
    showInNavigation: false,
  },
  {
    path: "/maintenance/[id]",
    label: "Maintenance Record Details",
    allowedRoles: ["CEO", "ADMIN", "MECHANIC", "OPERATOR", "DRIVER"],
    showInNavigation: false,
  },
  // --- Added when wiring useRouteGuard: these pages existed on disk with no
  // ROUTE_CONFIG entry, so enabling the guard would have redirected every
  // non-CEO/ADMIN role away from them (checkAccess denies unknown routes).
  // Roles mirror each page's own inline role check.
  {
    path: "/admin/api-health",
    label: "API Health",
    allowedRoles: ["CEO", "ADMIN"],
    category: "system",
    showInNavigation: false,
  },
  {
    path: "/finance/banking/bank-accounts/[id]",
    label: "Bank Account Detail",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/finance/transactions/payments/[id]",
    label: "Payment Detail",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT"],
    category: "finance",
    showInNavigation: false,
  },
  {
    path: "/hr/company-loans",
    label: "Company Loans",
    allowedRoles: ["CEO", "ADMIN", "HR", "ACCOUNTANT"],
    category: "people",
    showInNavigation: false,
  },
  {
    path: "/hr/loan-calculator",
    label: "Loan Calculator",
    allowedRoles: ["CEO", "ADMIN", "HR", "ACCOUNTANT"],
    category: "people",
    showInNavigation: false,
  },
  {
    path: "/reports/notebook",
    label: "Reports Notebook",
    allowedRoles: ["CEO", "ADMIN", "ACCOUNTANT", "HR"],
    category: "reports",
    showInNavigation: false,
  },
];

// Role-specific default landing pages
export const ROLE_DEFAULT_ROUTES: Record<UserRole, string> = {
  CEO: "/",
  ADMIN: "/",
  OPERATOR: "/trips",
  DRIVER: "/",
  MECHANIC: "/service-requests",
  SALESMAN: "/sales",
  ACCOUNTANT: "/finance",
  HR: "/users",
  WAREHOUSE_STAFF: "/inventory",
  // Not "/finance" — a Cashier isn't in Finance Overview's allowedRoles.
  CASHIER: "/finance/petty-cash",
};

function routeDebug(level: "log" | "warn" | "error", ...args: unknown[]) {
  if (
    process.env.NODE_ENV !== "production" &&
    process.env.NEXT_PUBLIC_ROUTE_DEBUG === "true"
  ) {
    console[level](...args);
  }
}

// Route guard hook
// AUDIT NOTE: this hook is exported but, as of this audit, not invoked
// anywhere in the app (no layout or page calls useRouteGuard()) — grep
// confirms zero call sites outside its own definition. middleware.ts's own
// comment on this describes it as the intended client-side half of access
// control ("useRouteGuard() redirects client-side once the session is
// known"), so this looks like an incomplete wiring rather than deliberate
// dead code. Its absence is a UX gap, not a data leak: RLS policies are
// documented as the actual security boundary regardless of what the UI
// shows or hides. Wiring this into a shared authenticated layout was left
// for a deliberate decision rather than done as part of this pass, since a
// mis-wired global redirect risks locking users out of pages they need —
// a worse failure mode than the current gap.
export function useRouteGuard() {
  const router = useRouter();
  const pathname = usePathname();
  const { user, isLoading: isUserLoading } = useSupabase();
  const { role, isInitialized } = useRole();

  useEffect(() => {
    routeDebug("log", "Navigated to:", pathname);
  }, [pathname]);

  const checkAccess = useCallback(
    (path: string): boolean => {
      try {
        // CEO/ADMIN role has full access to everything, even during role switching.
        // Do not move this below the overrides lookup — it's the lock-out safety net.
        const isOwnerOrAdmin =
          user?.role === 'ADMIN' ||
          user?.role === 'CEO';

        if (isOwnerOrAdmin) {
          routeDebug("log", `[RouteGuard] Owner/Admin access granted for ${path}`);
          return true;
        }

        if (!role) {
          routeDebug("warn", "[RouteGuard] No role provided for access check");
          return false;
        }

        const route = ROUTE_CONFIG.find((r) => routeMatches(path, r.path));
        if (!route) {
          routeDebug("warn", "Route not found:", path);
          return false;
        }

        const normalizedRole = normalizeRole(String(role));
        if (!normalizedRole) return false;
        const hasAccess = getEffectiveAllowedRoles(route).includes(normalizedRole);
        if (!hasAccess) {
          routeDebug("warn", "Access denied:", role, path);
        }

        return hasAccess;
      } catch (error) {
        routeDebug("error", "[RouteGuard] Error checking access:", error);
        return false;
      }
    },
    [role, user?.email, user?.role],
  );

  const redirectToDefault = useCallback(
    (userRole: UserRole) => {
      const defaultRoute = ROLE_DEFAULT_ROUTES[userRole];
      routeDebug("log", `[RouteGuard] Redirecting ${userRole} to ${defaultRoute}`);
      router.push(defaultRoute);
    },
    [router],
  );

  useEffect(() => {
    if (isUserLoading || !isInitialized) return;

    // Check if admin user - should always have access, no redirects.
    // Do not move this below the overrides lookup — it's the lock-out safety net.
    const isAdminUser =
      user?.role === 'ADMIN' ||
      user?.role === 'CEO';

    // Admin user should never be redirected, even when switching roles
    if (isAdminUser) {
      routeDebug("log", "[RouteGuard] Admin user detected, skipping all redirects");
      return;
    }

    if (!user) {
      routeDebug("log", "[RouteGuard] No user, waiting...");
      return;
    }

    if (!role) {
      routeDebug("log", "[RouteGuard] No role, waiting...");
      return;
    }

    const hasAccess = checkAccess(pathname);
    routeDebug("log", `[RouteGuard] ${pathname} access for ${role}: ${hasAccess}`);

    if (!hasAccess) {
      redirectToDefault(role);
    }
  }, [
    user,
    role,
    pathname,
    isUserLoading,
    isInitialized,
    checkAccess,
    redirectToDefault,
  ]);

  return { hasAccess: checkAccess, redirectToDefault };
}

// Get menu items for role
export function getMenuByRole(
  role: UserRole | null,
  _isAdmin: boolean,
  t: Record<string, string>,
  userEmail?: string | null,
  respectRoleSwitch: boolean = false, // ✅ New flag
): RouteConfig[] {
  const normalizedRole =
    role != null ? normalizeRole(String(role)) : null;
  if (!normalizedRole) return [];

  // CEO and ADMIN see all routes.
  // Do not move this below the overrides lookup — it's the lock-out safety net.
  const isOwnerOrAdminEmail = normalizedRole === 'CEO' || normalizedRole === 'ADMIN';

  if (
    isOwnerOrAdminEmail &&
    !respectRoleSwitch
  ) {
    routeDebug("log", "[RouteConfig] Admin/CEO gets full menu access");
    return ROUTE_CONFIG;
  }

  // CEO and ADMIN see all routes
  if (normalizedRole === "CEO" || normalizedRole === "ADMIN") {
    return ROUTE_CONFIG;
  }

  if (normalizedRole === "DRIVER") {
    return DRIVER_ROUTE_CONFIG;
  }

  // Others see only their allowed routes
  return ROUTE_CONFIG.filter((route) =>
    getEffectiveAllowedRoles(route).includes(normalizedRole),
  );
}

export function getNavigationMenuByRole(
  role: UserRole | null,
  isAdmin: boolean,
  t: Record<string, string>,
  userEmail?: string | null,
  respectRoleSwitch: boolean = false,
): RouteConfig[] {
  const navRole = role ? normalizeRole(String(role)) : null;
  return getMenuByRole(role, isAdmin, t, userEmail, respectRoleSwitch).filter(
    (route) =>
      !!route.category &&
      (route.showInNavigation !== false || (!!navRole && !!route.navRoles?.includes(navRole))),
  );
}

function routeMatches(pathname: string, routePath: string) {
  if (pathname === routePath) return true;
  const pathnameSegments = pathname.split('/').filter(Boolean);
  const routeSegments = routePath.split('/').filter(Boolean);
  if (pathnameSegments.length !== routeSegments.length) return false;
  return routeSegments.every((segment, index) =>
    segment.startsWith('[') ? true : segment === pathnameSegments[index],
  );
}

/** Used by the sidebar to hide trip shortcuts for roles without /trips access. */
export function roleHasTripsAccess(role: UserRole | null): boolean {
  const normalized = role != null ? normalizeRole(String(role)) : null;
  if (!normalized) return false;
  if (normalized === "DRIVER") return false;
  const tripRoute = ROUTE_CONFIG.find((r) => r.path === "/trips");
  return !!tripRoute && getEffectiveAllowedRoles(tripRoute).includes(normalized);
}

export { isValidRole, normalizeRole };
