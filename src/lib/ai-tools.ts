import 'server-only';

// Tools the company AI can call while answering.
//
// Everything here runs through `db`, the caller-scoped Supabase client from
// authenticateAiRequest, so row-level security applies: the AI can only see
// what the signed-in person could see on their own screens.
//
// Nothing here writes to the database. `propose_action` only checks that a
// change is allowed and hands it back to the chat screen as a button; the
// change happens when the person clicks Confirm, through the normal workflow
// engine with their own session and role.

import { getMachine, type EntityKind, type Transition } from '@/lib/workflow/state-machines';

type Db = any;
export interface AiPage { label: string; path: string; category?: string }
export interface AiAction {
  type: 'workflow' | 'open_page';
  label: string;
  why?: string;
  path?: string;
  kind?: EntityKind;
  id?: string;
  toState?: string;
  reason?: string;
  current?: string;
}
export interface AiToolContext {
  db: Db;
  role: string | null;
  userId: string;
  pages: AiPage[];
  actions: AiAction[];
}

// ─── Tool definitions (OpenAI-compatible function schemas) ──────────────────

const str = (description: string, extra: Record<string, any> = {}) => ({ type: 'string', description, ...extra });
const REQUEST_TYPES = ['cash', 'fuel', 'leave', 'expense', 'maintenance', 'parts', 'purchase_order'] as const;

export const AI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'find_trips',
      description: 'Search trips by trip number, place, client, driver or truck plate, and/or status. Returns newest first with ids, route, status, driver, truck, amount and dates.',
      parameters: {
        type: 'object',
        properties: {
          query: str('Text to match (trip number, origin, destination, client, driver name or plate). Optional.'),
          status: str('Trip status filter, e.g. pending, loading, in_transit, delivered, completed, cancelled. Optional.'),
          limit: { type: 'integer', description: 'Max rows, default 10, max 25.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_vehicles',
      description: 'Look up trucks, trailers and other vehicles by plate, make or type, and/or status. Includes the trip each one is on now and document/service due dates when recorded.',
      parameters: {
        type: 'object',
        properties: {
          query: str('Plate number, make, model or type. Optional.'),
          status: str('available, in_use, maintenance, out_of_service. Optional.'),
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_people',
      description: 'Look up staff (drivers, mechanics, office staff) by name and/or role. For drivers, includes the trip they are on now.',
      parameters: {
        type: 'object',
        properties: {
          query: str('Name or email to match. Optional.'),
          role: str('DRIVER, MECHANIC, OPERATOR, ACCOUNTANT, HR, CASHIER, SALESMAN, WAREHOUSE_STAFF, ADMIN, CEO. Optional.'),
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_invoices',
      description: 'Customer invoices: unpaid, overdue or by customer/number. Amounts are per currency.',
      parameters: {
        type: 'object',
        properties: {
          query: str('Invoice number or customer name. Optional.'),
          status: str('e.g. draft, sent, partially_paid, paid, overdue, cancelled. Optional.'),
          overdue_only: { type: 'boolean', description: 'Only unpaid invoices past their due date.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_requests',
      description: 'Requests that go through an approval workflow: cash, fuel, leave, expense, maintenance, parts, purchase_order. Returns ids, status, amount, who asked, and the workflow kind needed for propose_action.',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: [...REQUEST_TYPES] },
          status: str('e.g. pending, approved, rejected, disbursed, issued. Optional.'),
          query: str('Text to match in number, purpose, description or the name of the person who asked. Optional.'),
        },
        required: ['type'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fuel_summary',
      description: 'Fuel use and cost over the last N days, per vehicle, from fuel logs.',
      parameters: {
        type: 'object',
        properties: {
          days: { type: 'integer', description: 'Look-back window, default 30.' },
          vehicle: str('Plate to narrow to one vehicle. Optional.'),
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_contracts',
      description: 'Customer contracts: by customer or number, status, or those ending soon. Includes the customer, dates and value.',
      parameters: {
        type: 'object',
        properties: {
          query: str('Customer name or contract number. Optional.'),
          status: str('Contract status, e.g. active, draft, expired. Optional.'),
          ending_within_days: { type: 'integer', description: 'Only contracts ending within this many days. Optional.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'driver_scorecard',
      description: 'Per-driver performance over the last N days: trips, delivered, cancelled, still open, revenue by currency, and the date of their last trip. Use it to compare drivers or find who needs coaching.',
      parameters: {
        type: 'object',
        properties: {
          days: { type: 'integer', description: 'Look-back window, default 90, max 365.' },
          query: str('Driver name. Optional.'),
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'low_stock',
      description: 'Spare parts and store items at or below their minimum stock level.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'system_guide',
      description: 'How the Calvary Connect system works for this user: the pages they can open (with paths) and the approval workflows (states, who can move them). Use it for "where do I…", "how do I…", "who approves…" questions.',
      parameters: {
        type: 'object',
        properties: {
          topic: str('Keyword like "cash", "leave", "trip", "fuel", "invoice", "maintenance". Optional; empty lists everything.'),
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_action',
      description:
        'Suggest a change or a page for the user. It does NOT change anything: the user sees a button and must click Confirm. ' +
        'type "workflow" moves a record to a new status (needs kind, id, to_state from find_* results; the system checks the user is allowed). ' +
        'type "open_page" offers a link to a page path from system_guide (use it for things done in a form, like creating a trip or paying out cash).',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['workflow', 'open_page'] },
          label: str('Short button text, e.g. "Approve leave for Juma" or "Open Cash Requests".'),
          why: str('One sentence on why this is suggested.'),
          kind: { type: 'string', enum: ['trip', 'maintenance_request', 'fuel_request', 'expense', 'leave_request', 'fuel_anomaly', 'purchase_order', 'disciplinary_case', 'separation_case', 'performance_review', 'cash_request'] },
          id: str('Record id (uuid) for workflow actions.'),
          to_state: str('Target status for workflow actions.'),
          reason: str('Reason text, required when rejecting or cancelling.'),
          path: str('Page path for open_page, e.g. /finance/cash-requests.'),
        },
        required: ['type', 'label'],
      },
    },
  },
] as const;

// ─── Helpers ────────────────────────────────────────────────────────────────

const ACTIVE_TRIP = ['loading', 'in_transit', 'in transit', 'in_progress', 'active', 'LOADING', 'IN_TRANSIT'];

function matches(row: Record<string, any>, query: string | undefined, fields: string[]) {
  if (!query) return true;
  const q = query.toLowerCase();
  return fields.some((f) => String(row?.[f] ?? '').toLowerCase().includes(q));
}
const day = (v: any) => (v ? String(v).slice(0, 10) : undefined);
const clamp = (n: any, def: number, max: number) => Math.min(Math.max(Number(n) || def, 1), max);
function compact<T extends Record<string, any>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')) as Partial<T>;
}

async function rows(db: Db, table: string, build: (q: any) => any = (q) => q, limit = 300): Promise<any[]> {
  const { data, error } = await build(db.from(table).select('*')).limit(limit);
  if (error) throw new Error(`${table}: ${error.message}`);
  return data ?? [];
}

async function nameMaps(db: Db) {
  const [people, vehicles] = await Promise.all([
    rows(db, 'user_profiles', (q) => q, 500).catch(() => []),
    rows(db, 'vehicles', (q) => q, 500).catch(() => []),
  ]);
  return {
    person: new Map(people.map((p: any) => [p.id, p.name || p.email])),
    plate: new Map(vehicles.map((v: any) => [v.id, v.plate_number])),
  };
}

// ─── Tool implementations ───────────────────────────────────────────────────

async function findTrips(ctx: AiToolContext, a: any) {
  const limit = clamp(a.limit, 10, 25);
  const [trips, names] = await Promise.all([
    rows(ctx.db, 'trips', (q) => {
      let x = q.order('created_at', { ascending: false });
      if (a.status) x = x.ilike('status', String(a.status).replace(/\s+/g, '_'));
      return x;
    }, 400),
    nameMaps(ctx.db),
  ]);
  const out = trips
    .map((t) => ({ ...t, _driver: names.person.get(t.driver_id), _plate: names.plate.get(t.truck_id) }))
    .filter((t) => matches(t, a.query, ['trip_number', 'origin', 'destination', 'client', 'cargo_type', '_driver', '_plate', 'tracking_code']))
    .slice(0, limit)
    .map((t) => compact({
      id: t.id, kind: 'trip', number: t.trip_number, status: t.status,
      route: [t.origin, t.destination].filter(Boolean).join(' → '),
      client: t.client, cargo: t.cargo_type ?? t.cargo,
      driver: t._driver, truck: t._plate,
      amount: t.sales_amount ?? t.total_amount, currency: t.currency,
      created: day(t.created_at), departed: day(t.departed_at), delivered: day(t.delivered_at),
    }));
  return { count: out.length, trips: out };
}

async function findVehicles(ctx: AiToolContext, a: any) {
  const [vehicles, active, names] = await Promise.all([
    rows(ctx.db, 'vehicles', (q) => q.order('plate_number'), 500),
    rows(ctx.db, 'trips', (q) => q.in('status', ACTIVE_TRIP), 200).catch(() => []),
    nameMaps(ctx.db),
  ]);
  const onTrip = new Map<string, any>();
  for (const t of active) for (const id of [t.truck_id, t.trailer_id]) if (id) onTrip.set(id, t);
  const out = vehicles
    .filter((v) => !a.status || String(v.status).toLowerCase() === String(a.status).toLowerCase())
    .filter((v) => matches(v, a.query, ['plate_number', 'make', 'model', 'type', 'trailer_sub_type']))
    .slice(0, 25)
    .map((v) => {
      const t = onTrip.get(v.id);
      return compact({
        id: v.id, plate: v.plate_number, type: v.type, make: [v.make, v.model].filter(Boolean).join(' '),
        status: v.status, year: v.year, odometer_km: v.odometer ?? v.mileage ?? v.current_mileage,
        on_trip: t ? `${t.trip_number ?? ''} ${t.origin ?? ''} → ${t.destination ?? ''} (${t.status}, driver ${names.person.get(t.driver_id) ?? 'unassigned'})`.trim() : undefined,
        insurance_expires: day(v.insurance_expiry ?? v.insurance_expiry_date),
        registration_expires: day(v.registration_expiry ?? v.registration_expiry_date),
        road_license_expires: day(v.road_license_expiry),
        inspection_due: day(v.inspection_expiry ?? v.next_inspection_date),
        next_service: day(v.next_service_date ?? v.next_maintenance_due),
      });
    });
  return { count: out.length, total_in_fleet: vehicles.length, vehicles: out };
}

async function findPeople(ctx: AiToolContext, a: any) {
  const [people, active, names] = await Promise.all([
    rows(ctx.db, 'user_profiles', (q) => (a.role ? q.eq('role', String(a.role).toUpperCase()) : q).order('name'), 500),
    rows(ctx.db, 'trips', (q) => q.in('status', ACTIVE_TRIP), 200).catch(() => []),
    nameMaps(ctx.db),
  ]);
  const tripOf = new Map(active.filter((t) => t.driver_id).map((t) => [t.driver_id, t]));
  const out = people
    .filter((p) => String(p.status || '').toLowerCase() !== 'deleted')
    .filter((p) => matches(p, a.query, ['name', 'email']))
    .slice(0, 25)
    .map((p) => {
      const t = tripOf.get(p.id);
      return compact({
        id: p.id, name: p.name, role: p.role, status: p.status, phone: p.phone,
        on_trip: t ? `${t.trip_number ?? ''} ${t.origin ?? ''} → ${t.destination ?? ''} (${t.status}, truck ${names.plate.get(t.truck_id) ?? '?'})`.trim() : undefined,
      });
    });
  return { count: out.length, people: out };
}

async function findInvoices(ctx: AiToolContext, a: any) {
  const { data, error } = await ctx.db
    .from('invoices').select('*, customers:customer_id(company_name)')
    .order('created_at', { ascending: false }).limit(400);
  if (error) throw new Error(`invoices: ${error.message}`);
  const today = new Date().toISOString().slice(0, 10);
  const out = (data ?? [])
    .filter((i: any) => (i.type ?? 'receivable') === 'receivable')
    .map((i: any) => ({ ...i, _customer: i.customers?.company_name }))
    .filter((i: any) => !a.status || String(i.status).toLowerCase() === String(a.status).toLowerCase())
    .filter((i: any) => !a.overdue_only || (!['paid', 'cancelled'].includes(String(i.status)) && i.due_date && String(i.due_date) < today))
    .filter((i: any) => matches(i, a.query, ['invoice_number', '_customer']))
    .slice(0, 20)
    .map((i: any) => compact({
      id: i.id, number: i.invoice_number, customer: i._customer, status: i.status,
      amount: i.total_amount, paid: i.paid_amount ?? i.amount_paid, currency: i.currency, issued: day(i.issue_date ?? i.created_at), due: day(i.due_date),
    }));
  const owed: Record<string, number> = {};
  for (const i of out) if (!['paid', 'cancelled'].includes(String(i.status))) {
    const c = String(i.currency || 'TZS');
    owed[c] = (owed[c] || 0) + (Number(i.amount) || 0) - (Number(i.paid) || 0);
  }
  return { count: out.length, unpaid_total_by_currency: owed, invoices: out };
}

async function findContracts(ctx: AiToolContext, a: any) {
  const { data, error } = await ctx.db
    .from('contracts').select('*, customers:customer_id(company_name)')
    .order('created_at', { ascending: false }).limit(300);
  if (error) throw new Error(`contracts: ${error.message}`);
  const now = Date.now();
  const within = Number(a.ending_within_days) > 0 ? Number(a.ending_within_days) : null;
  const out = (data ?? [])
    .map((c: any) => ({ ...c, _customer: c.customers?.company_name, _days: c.end_date ? Math.ceil((new Date(c.end_date).getTime() - now) / 864e5) : null }))
    .filter((c: any) => !a.status || String(c.status).toLowerCase() === String(a.status).toLowerCase())
    .filter((c: any) => within === null || (c._days !== null && c._days >= 0 && c._days <= within))
    .filter((c: any) => matches(c, a.query, ['contract_number', '_customer', 'title']))
    .slice(0, 25)
    .map((c: any) => compact({
      id: c.id, number: c.contract_number, title: c.title, customer: c._customer, status: c.status,
      starts: day(c.start_date), ends: day(c.end_date), days_left: c._days ?? undefined,
      value: c.contract_value ?? c.value ?? c.total_value, currency: c.currency,
    }));
  return { count: out.length, contracts: out };
}

async function driverScorecard(ctx: AiToolContext, a: any) {
  const days = clamp(a.days, 90, 365);
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const [drivers, trips] = await Promise.all([
    rows(ctx.db, 'user_profiles', (q) => q.eq('role', 'DRIVER').order('name'), 500),
    rows(ctx.db, 'trips', (q) => q.gte('created_at', since).order('created_at', { ascending: false }), 1000),
  ]);
  const done = ['delivered', 'completed', 'closed', 'invoiced', 'paid'];
  const open = ['pending', 'loading', 'in_transit', 'in transit', 'in_progress', 'active', 'assigned'];
  const out = drivers
    .filter((d: any) => String(d.status || '').toLowerCase() !== 'deleted')
    .filter((d: any) => matches(d, a.query, ['name', 'email']))
    .map((d: any) => {
      const mine = trips.filter((t: any) => t.driver_id === d.id);
      const st = (t: any) => String(t.status || '').toLowerCase();
      const revenue: Record<string, number> = {};
      for (const t of mine) if (done.includes(st(t))) {
        const c = String(t.currency || 'TZS');
        revenue[c] = (revenue[c] || 0) + (Number(t.sales_amount ?? t.total_amount) || 0);
      }
      return compact({
        name: d.name, status: d.status,
        trips: mine.length,
        delivered: mine.filter((t: any) => done.includes(st(t))).length,
        cancelled: mine.filter((t: any) => st(t) === 'cancelled').length,
        open: mine.filter((t: any) => open.includes(st(t))).length,
        revenue_by_currency: Object.keys(revenue).length ? revenue : undefined,
        last_trip: day(mine[0]?.created_at),
      });
    })
    .sort((x: any, y: any) => (y.trips || 0) - (x.trips || 0))
    .slice(0, 40);
  return { window_days: days, drivers_total: drivers.length, trips_in_window: trips.length, drivers: out };
}

const REQUEST_TABLES: Record<string, { table: string; kind?: EntityKind; numberCol: string[]; who: string[] }> = {
  cash: { table: 'cash_requests', kind: 'cash_request', numberCol: ['request_number', 'purpose'], who: ['requester_id'] },
  fuel: { table: 'fuel_requests', kind: 'fuel_request', numberCol: ['request_number', 'notes', 'reason'], who: ['driver_id', 'requested_by'] },
  leave: { table: 'leave_requests', kind: 'leave_request', numberCol: ['leave_type', 'reason'], who: ['user_id', 'employee_id'] },
  expense: { table: 'expenses', kind: 'expense', numberCol: ['description', 'category', 'reference'], who: ['created_by', 'user_id', 'submitted_by'] },
  maintenance: { table: 'maintenance_records', kind: 'maintenance_request', numberCol: ['description', 'title', 'type'], who: ['reported_by', 'requested_by', 'mechanic_id'] },
  parts: { table: 'parts_requests', numberCol: ['part_name', 'notes', 'reason'], who: ['requested_by', 'mechanic_id'] },
  purchase_order: { table: 'purchase_orders', kind: 'purchase_order', numberCol: ['po_number', 'notes'], who: ['created_by'] },
};

async function findRequests(ctx: AiToolContext, a: any) {
  const spec = REQUEST_TABLES[String(a.type)];
  if (!spec) return { error: `Unknown request type. Use one of: ${Object.keys(REQUEST_TABLES).join(', ')}` };
  const [list, names] = await Promise.all([
    rows(ctx.db, spec.table, (q) => {
      let x = q.order('created_at', { ascending: false });
      if (a.status) x = x.eq('status', String(a.status).toLowerCase());
      return x;
    }, 300),
    nameMaps(ctx.db),
  ]);
  const out = list
    // Match the person's name too ("Peter's leave"), not just the record text.
    .map((r) => ({ ...r, _who: names.person.get(spec.who.map((c) => r[c]).find(Boolean)) }))
    .filter((r) => matches(r, a.query, [...spec.numberCol, '_who']))
    .slice(0, 20)
    .map((r) => {
      const whoId = spec.who.map((c) => r[c]).find(Boolean);
      return compact({
        id: r.id, kind: spec.kind, status: r.status,
        number: spec.numberCol.map((c) => r[c]).find(Boolean),
        amount: r.amount ?? r.total_amount ?? r.estimated_cost ?? r.cost ?? r.quantity_requested,
        currency: r.currency, who: whoId ? names.person.get(whoId) : undefined,
        vehicle: r.vehicle_id ? names.plate.get(r.vehicle_id) : undefined,
        from: day(r.start_date), to: day(r.end_date), created: day(r.created_at),
      });
    });
  return { type: a.type, count: out.length, requests: out };
}

async function fuelSummary(ctx: AiToolContext, a: any) {
  const days = clamp(a.days, 30, 365);
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const [logs, names] = await Promise.all([
    rows(ctx.db, 'fuel_logs', (q) => q.gte('fuel_date', since).order('fuel_date', { ascending: false }), 1000)
      .catch(() => rows(ctx.db, 'fuel_logs', (q) => q.order('created_at', { ascending: false }), 1000)),
    nameMaps(ctx.db),
  ]);
  const per = new Map<string, { plate: string; litres: number; cost: number; fills: number }>();
  for (const l of logs) {
    const plate = names.plate.get(l.vehicle_id) ?? 'unknown';
    if (a.vehicle && !plate.toLowerCase().includes(String(a.vehicle).toLowerCase())) continue;
    const e = per.get(plate) ?? { plate, litres: 0, cost: 0, fills: 0 };
    e.litres += Number(l.litres ?? l.liters ?? l.quantity) || 0;
    e.cost += Number(l.total_cost ?? l.cost ?? l.amount) || 0;
    e.fills += 1;
    per.set(plate, e);
  }
  const vehicles = [...per.values()].sort((x, y) => y.cost - x.cost).slice(0, 20)
    .map((v) => ({ ...v, litres: Math.round(v.litres), cost: Math.round(v.cost) }));
  return { since, days, vehicles, total_litres: vehicles.reduce((s, v) => s + v.litres, 0), total_cost: vehicles.reduce((s, v) => s + v.cost, 0) };
}

async function lowStock(ctx: AiToolContext) {
  const items = await rows(ctx.db, 'inventory', (q) => q, 1000).catch(() => rows(ctx.db, 'spare_parts', (q) => q, 1000));
  const low = items
    .map((i) => ({ name: i.name ?? i.part_name ?? i.item_name, qty: Number(i.quantity_available ?? i.quantity ?? i.stock_quantity ?? 0), min: Number(i.min_stock_level ?? i.reorder_level ?? i.minimum_stock ?? 0), unit: i.unit }))
    .filter((i) => i.min > 0 && i.qty <= i.min)
    .sort((x, y) => x.qty - x.min - (y.qty - y.min))
    .slice(0, 30);
  return { count: low.length, items: low };
}

const WORKFLOW_KINDS: EntityKind[] = ['trip', 'maintenance_request', 'fuel_request', 'expense', 'leave_request', 'fuel_anomaly', 'purchase_order', 'disciplinary_case', 'separation_case', 'performance_review', 'bank_statement_batch', 'cash_request'];

// Transitions that need a form the chat can't fill (account to pay from,
// receipt lines). The AI links to the page instead.
const FORM_ONLY = new Set(['cash_request:disbursed', 'cash_request:retired', 'bank_statement_batch:posted']);

function roleCan(t: Transition, role: string | null) {
  return !t.roles || t.roles.length === 0 || (!!role && (t.roles as string[]).includes(role));
}

function systemGuide(ctx: AiToolContext, a: any) {
  const topic = String(a.topic || '').toLowerCase().trim();
  const words = topic.split(/[\s_-]+/).filter((w) => w.length > 2);
  const hit = (s: string) => !topic || words.some((w) => s.toLowerCase().includes(w.replace(/s$/, '')));
  const pages = ctx.pages.filter((p) => hit(`${p.label} ${p.path} ${p.category ?? ''}`)).slice(0, 40);
  const workflows = WORKFLOW_KINDS.filter((k) => hit(k.replace(/_/g, ' '))).map((k) => {
    const m = getMachine(k);
    return {
      kind: k,
      states: m.states,
      moves: Object.entries(m.transitions).flatMap(([from, list]) =>
        (list as Transition[]).map((t) => compact({
          from, to: t.to, label: t.label,
          who: t.roles?.length ? (t.roles as string[]).join('/') : 'anyone involved',
          you_can: roleCan(t, ctx.role),
          needs_reason: t.requireReason || undefined,
          approval_limits_apply: t.requiresApproval || undefined,
          done_in_page_form: FORM_ONLY.has(`${k}:${t.to}`) || undefined,
        }))),
    };
  });
  return { your_role: ctx.role, pages, workflows };
}

async function proposeAction(ctx: AiToolContext, a: any) {
  const label = String(a.label || '').slice(0, 80);
  if (a.type === 'open_page') {
    const path = String(a.path || '');
    const page = ctx.pages.find((p) => p.path === path) ?? ctx.pages.find((p) => path.startsWith(p.path + '/'));
    if (!page) return { ok: false, error: `This user cannot open ${path || '(no path)'}. Use system_guide to find a page they can open.` };
    if (!ctx.actions.some((x) => x.type === 'open_page' && x.path === path)) {
      ctx.actions.push({ type: 'open_page', label: label || `Open ${page.label}`, path, why: a.why });
    }
    return { ok: true, shown_to_user: true };
  }
  if (a.type !== 'workflow') return { ok: false, error: 'type must be workflow or open_page' };

  const kind = a.kind as EntityKind;
  if (!WORKFLOW_KINDS.includes(kind)) return { ok: false, error: 'Unknown workflow kind.' };
  const toState = String(a.to_state || '').toLowerCase();
  if (FORM_ONLY.has(`${kind}:${toState}`)) {
    return { ok: false, error: 'This step needs a form (account, receipts). Offer an open_page action to the right page instead.' };
  }
  const machine = getMachine(kind);
  const { data: entity, error } = await ctx.db.from(machine.table).select('*').eq('id', String(a.id || '')).maybeSingle();
  if (error || !entity) return { ok: false, error: `No ${kind} with that id is visible to this user.` };
  const current = String(entity[machine.statusColumn ?? 'status'] ?? '').toLowerCase();
  const move = ((machine.transitions as any)[current] as Transition[] | undefined)?.find((t) => t.to === toState);
  if (!move) {
    const options = (((machine.transitions as any)[current] as Transition[] | undefined) ?? []).map((t) => t.to);
    return { ok: false, error: `A ${kind} that is "${current}" can't go to "${toState}". It can go to: ${options.join(', ') || 'nothing (final state)'}.` };
  }
  if (!roleCan(move, ctx.role)) return { ok: false, error: `Role ${ctx.role} can't do "${move.label}". Allowed: ${(move.roles as string[]).join(', ')}.` };
  if (move.requireReason && !String(a.reason || '').trim()) return { ok: false, error: 'This step needs a reason. Ask the user for one, then propose again with reason.' };

  if (ctx.actions.some((x) => x.type === 'workflow' && x.kind === kind && x.id === entity.id && x.toState === toState)) {
    return { ok: true, shown_to_user: true, note: 'Already offered.' };
  }
  ctx.actions.push({ type: 'workflow', label: label || move.label, why: a.why, kind, id: entity.id, toState, reason: a.reason ? String(a.reason).slice(0, 500) : undefined, current });
  return { ok: true, shown_to_user: true, note: 'The user must click Confirm; the system re-checks permissions and approval limits then.' };
}

export async function runAiTool(ctx: AiToolContext, name: string, args: any): Promise<unknown> {
  try {
    switch (name) {
      case 'find_trips': return await findTrips(ctx, args);
      case 'find_vehicles': return await findVehicles(ctx, args);
      case 'find_people': return await findPeople(ctx, args);
      case 'find_invoices': return await findInvoices(ctx, args);
      case 'find_requests': return await findRequests(ctx, args);
      case 'fuel_summary': return await fuelSummary(ctx, args);
      case 'find_contracts': return await findContracts(ctx, args);
      case 'driver_scorecard': return await driverScorecard(ctx, args);
      case 'low_stock': return await lowStock(ctx);
      case 'system_guide': return systemGuide(ctx, args);
      case 'propose_action': return await proposeAction(ctx, args);
      default: return { error: `Unknown tool ${name}` };
    }
  } catch (err: any) {
    // Tell the model, so it can say the data is unavailable instead of guessing.
    return { error: `Could not read data: ${String(err?.message || err).slice(0, 200)}` };
  }
}
