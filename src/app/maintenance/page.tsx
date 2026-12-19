'use client';

import { useMaintenance } from '@/hooks/data/use-maintenance';
import { useFleetVehicles } from '@/hooks/data/use-fleet-vehicles';
import { useRole } from '@/hooks/use-role';
import { useCurrency } from '@/hooks/use-currency';
import { useLanguage } from '@/hooks/use-language';
import { useState } from 'react';
import Link from 'next/link';
import { authHeaders } from '@/lib/auth-headers';
import { PageHeader, SectionCard, StatCard } from '@/components/shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import {
    Wrench,
    Plus,
    AlertTriangle,
    Clock,
    CheckCircle2,
    Pause,
    Eye,
    Edit,
    Filter,
    Sparkles,
    Loader2,
    ListChecks,
    Activity,
    AlertOctagon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';

export default function MaintenancePage() {
    const { role, isAdmin } = useRole();
    const { format } = useCurrency();
    const { t } = useLanguage();
    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState<'all' | 'requested' | 'scheduled' | 'in_progress' | 'completed' | 'postponed' | 'cancelled'>('all');
    const [priorityFilter, setPriorityFilter] = useState<'all' | 'critical' | 'high' | 'medium' | 'low'>('all');
    const [typeFilter, setTypeFilter] = useState<'all' | 'scheduled' | 'preventive' | 'repair' | 'breakdown' | 'inspection'>('all');
    const [vehicleFilter, setVehicleFilter] = useState('all');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [dateRange, setDateRange] = useState('all');
    const [pageSize, setPageSize] = useState(10);
    const [currentPage, setCurrentPage] = useState(1);
    const [scanning, setScanning] = useState(false);

    const runPreventiveScan = async () => {
        setScanning(true);
        try {
            const res = await fetch('/api/maintenance/preventive', { method: 'POST', headers: await authHeaders() });
            const json = await res.json();
            if (!json.ok) throw new Error(json.error ?? 'Scan failed');
            toast({
                title: 'Preventive scan complete',
                description: `${json.scanned} vehicles scanned · ${json.created} tickets opened · ${json.skipped} skipped`,
            });
            // Force reload
            window.location.reload();
        } catch (err: any) {
            toast({ title: 'Scan failed', description: err?.message ?? 'Unknown error', variant: 'destructive' });
        } finally {
            setScanning(false);
        }
    };

    const { vehicles: fleetVehicles } = useFleetVehicles();

    const { records, loading, error, refetch, stats } = useMaintenance({
        status: statusFilter === 'all' ? undefined : statusFilter,
        priority: priorityFilter === 'all' ? undefined : priorityFilter,
        type: typeFilter === 'all' ? undefined : typeFilter,
        vehicle_id: vehicleFilter === 'all' ? undefined : vehicleFilter,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        search: search || undefined,
    });

    const paginatedRecords = records.slice(
        (currentPage - 1) * pageSize,
        currentPage * pageSize
    );
    const totalPages = Math.ceil(records.length / pageSize);

    const applyDuration = (range: string) => {
        setDateRange(range);
        setCurrentPage(1);
        if (range === 'custom') return;
        if (range === 'all') {
            setDateFrom('');
            setDateTo('');
            return;
        }

        const end = new Date();
        const start = new Date(end);
        if (range === 'year') {
            start.setMonth(0, 1);
        } else {
            start.setDate(start.getDate() - Number(range));
        }
        const toInputDate = (date: Date) => {
            const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
            return localDate.toISOString().slice(0, 10);
        };
        setDateFrom(toInputDate(start));
        setDateTo(toInputDate(end));
    };

    const clearFilters = () => {
        setSearch('');
        setStatusFilter('all');
        setPriorityFilter('all');
        setTypeFilter('all');
        setVehicleFilter('all');
        setDateRange('all');
        setDateFrom('');
        setDateTo('');
        setCurrentPage(1);
    };

    const getPriorityColor = (priority: string) => {
        switch (priority) {
            case 'critical': return 'bg-destructive/10 text-destructive dark:bg-destructive/30';
            case 'high': return 'bg-warning/10 text-warning dark:bg-warning/30';
            case 'medium': return 'bg-primary/10 text-primary dark:bg-primary/30';
            case 'low': return 'bg-muted/50 text-muted-foreground dark:bg-muted/30';
            default: return 'bg-muted/50 text-muted-foreground';
        }
    };

    const getStatusColor = (status: string) => {
        switch (status) {
            case 'requested': return 'bg-accent/10 text-accent-foreground dark:bg-accent/30';
            case 'scheduled': return 'bg-primary/10 text-primary dark:bg-primary/30';
            case 'in_progress': return 'bg-warning/10 text-warning dark:bg-warning/30';
            case 'completed': return 'bg-success/10 text-success dark:bg-success/30';
            case 'postponed': return 'bg-warning/10 text-warning dark:bg-warning/30';
            case 'cancelled': return 'bg-muted/50 text-muted-foreground dark:bg-muted/30';
            default: return 'bg-muted/50 text-muted-foreground';
        }
    };

    if (!isAdmin) return <div className="p-8 text-center text-muted-foreground">Access denied</div>;

    return (
        <div className="space-y-6 pb-safe-bottom">
            {/* Header */}
            <PageHeader
                eyebrow="Fleet"
                title="Maintenance"
                subtitle="Fleet servicing, repairs and inspections"
                icon={Wrench}
                actions={
                    <>
                        <Button
                            variant="outline"
                            onClick={runPreventiveScan}
                            disabled={scanning}
                            className="gap-2"
                        >
                            {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                            Preventive Scan
                        </Button>
                        <Link href="/maintenance/new">
                            <Button className="bg-primary hover:bg-primary/90 text-primary-foreground gap-2">
                                <Plus className="w-4 h-4" />
                                New Record
                            </Button>
                        </Link>
                    </>
                }
            />

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 xl:gap-4">
                {([
                    { label: 'Total', value: stats.total, sub: 'All maintenance records', icon: ListChecks, accent: 'bg-muted text-muted-foreground', filterValue: 'all' as const },
                    { label: 'Pending Review', value: stats.requested, sub: 'Awaiting review', icon: AlertTriangle, accent: 'bg-info/10 text-info', filterValue: 'requested' as const },
                    { label: 'Scheduled', value: stats.scheduled, sub: 'Planned maintenance', icon: Clock, accent: 'bg-primary/10 text-primary', filterValue: 'scheduled' as const },
                    { label: 'In Progress', value: stats.in_progress, sub: 'Active maintenance work', icon: Activity, accent: 'bg-warning/10 text-warning', filterValue: 'in_progress' as const },
                    { label: 'Completed', value: stats.completed, sub: `Completed spend · ${format(stats.totalCompletedCost)}`, icon: CheckCircle2, accent: 'bg-success/10 text-success', filterValue: 'completed' as const },
                    { label: 'Postponed', value: stats.postponed, sub: 'Paused maintenance', icon: Pause, accent: 'bg-accent/10 text-accent-foreground', filterValue: 'postponed' as const },
                    { label: 'Overdue', value: stats.overdue, sub: 'Past scheduled date', icon: AlertOctagon, accent: 'bg-destructive/10 text-destructive', filterValue: null },
                ]).map((card) => {
                    const isActive = card.filterValue !== null && statusFilter === card.filterValue;
                    const handleCardKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
                        if (card.filterValue !== null && (event.key === 'Enter' || event.key === ' ')) {
                            event.preventDefault();
                            setStatusFilter(card.filterValue);
                            setCurrentPage(1);
                        }
                    };
                    return (
                        <div
                            key={card.label}
                            role={card.filterValue !== null ? 'button' : undefined}
                            tabIndex={card.filterValue !== null ? 0 : undefined}
                            onClick={card.filterValue !== null ? () => { setStatusFilter(card.filterValue); setCurrentPage(1); } : undefined}
                            onKeyDown={handleCardKeyDown}
                            className={cn(
                                'h-full min-h-[148px] rounded-xl border border-border bg-card p-4 shadow-sm transition-all',
                                card.filterValue !== null && 'cursor-pointer hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                                isActive && 'border-primary ring-1 ring-primary/30',
                            )}
                        >
                            <StatCard
                                label={card.label}
                                value={card.value}
                                sub={card.sub}
                                icon={card.icon}
                                accent={card.accent}
                            />
                        </div>
                    );
                })}
            </div>

            <SectionCard title="Maintenance Report Filters" padded>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                    <Input
                        placeholder="Search record #, title, technician..."
                        value={search}
                        onChange={(e) => {
                            setSearch(e.target.value);
                            setCurrentPage(1);
                        }}
                    />
                    <Select value={vehicleFilter} onValueChange={(value) => { setVehicleFilter(value); setCurrentPage(1); }}>
                        <SelectTrigger aria-label="Filter by truck">
                            <SelectValue placeholder="All trucks" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All trucks</SelectItem>
                            {fleetVehicles
                                .filter((vehicle) => vehicle.type === 'TRUCK_HEAD' || vehicle.type === 'DUMP_TRUCK')
                                .map((vehicle) => (
                                    <SelectItem key={vehicle.id} value={vehicle.id}>
                                        {vehicle.plateNumber || vehicle.plate_number || vehicle.id} · {vehicle.make} {vehicle.model}
                                    </SelectItem>
                                ))}
                        </SelectContent>
                    </Select>
                    <Select value={dateRange} onValueChange={applyDuration}>
                        <SelectTrigger aria-label="Report duration">
                            <SelectValue placeholder="Report duration" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All time</SelectItem>
                            <SelectItem value="30">Last 30 days</SelectItem>
                            <SelectItem value="90">Last 90 days</SelectItem>
                            <SelectItem value="180">Last 6 months</SelectItem>
                            <SelectItem value="year">This year</SelectItem>
                            <SelectItem value="custom">Custom date range</SelectItem>
                        </SelectContent>
                    </Select>
                    <Select value={statusFilter} onValueChange={(val) => { setStatusFilter(val as typeof statusFilter); setCurrentPage(1); }}>
                        <SelectTrigger aria-label="Filter by status">
                            <SelectValue placeholder="Status" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All statuses</SelectItem>
                            <SelectItem value="requested">Requested</SelectItem>
                            <SelectItem value="scheduled">Scheduled</SelectItem>
                            <SelectItem value="in_progress">In Progress</SelectItem>
                            <SelectItem value="completed">Completed</SelectItem>
                            <SelectItem value="postponed">Postponed</SelectItem>
                            <SelectItem value="cancelled">Cancelled</SelectItem>
                        </SelectContent>
                    </Select>
                    <Select value={typeFilter} onValueChange={(val) => { setTypeFilter(val as typeof typeFilter); setCurrentPage(1); }}>
                        <SelectTrigger aria-label="Filter by maintenance type">
                            <SelectValue placeholder="Type" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All types</SelectItem>
                            <SelectItem value="scheduled">Scheduled</SelectItem>
                            <SelectItem value="preventive">Preventive</SelectItem>
                            <SelectItem value="repair">Repair</SelectItem>
                            <SelectItem value="breakdown">Breakdown</SelectItem>
                            <SelectItem value="inspection">Inspection</SelectItem>
                        </SelectContent>
                    </Select>
                    <Select value={priorityFilter} onValueChange={(val) => { setPriorityFilter(val as typeof priorityFilter); setCurrentPage(1); }}>
                        <SelectTrigger aria-label="Filter by priority">
                            <SelectValue placeholder="Priority" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All priorities</SelectItem>
                            <SelectItem value="critical">Critical</SelectItem>
                            <SelectItem value="high">High</SelectItem>
                            <SelectItem value="medium">Medium</SelectItem>
                            <SelectItem value="low">Low</SelectItem>
                        </SelectContent>
                    </Select>
                    {(dateRange === 'custom' || dateFrom || dateTo) && (
                        <>
                            <div className="space-y-1">
                                <label htmlFor="maintenance-date-from" className="text-xs text-muted-foreground">From</label>
                                <Input id="maintenance-date-from" type="date" value={dateFrom} max={dateTo || undefined} onChange={(event) => { setDateFrom(event.target.value); setDateRange('custom'); setCurrentPage(1); }} />
                            </div>
                            <div className="space-y-1">
                                <label htmlFor="maintenance-date-to" className="text-xs text-muted-foreground">To</label>
                                <Input id="maintenance-date-to" type="date" value={dateTo} min={dateFrom || undefined} onChange={(event) => { setDateTo(event.target.value); setDateRange('custom'); setCurrentPage(1); }} />
                            </div>
                        </>
                    )}
                    <Button variant="outline" className="w-full gap-2" onClick={clearFilters}>
                        <Filter className="w-4 h-4" />
                        Clear filters
                    </Button>
                </div>
                <p className="mt-3 text-xs text-muted-foreground">
                    {vehicleFilter !== 'all' ? `Showing records for ${fleetVehicles.find((vehicle) => vehicle.id === vehicleFilter)?.plateNumber || 'selected truck'}` : 'Showing records for all trucks'}
                    {dateFrom || dateTo ? ` · ${dateFrom || 'Start'} to ${dateTo || 'Today'}` : ' · All dates'}
                </p>
            </SectionCard>

            {/* Data Table */}
            <SectionCard title="Maintenance Records" padded={false}>
                {loading ? (
                    <div className="text-center py-12 text-muted-foreground flex flex-col items-center gap-3">
                        <Loader2 className="w-8 h-8 animate-spin" />
                        <p>Loading records...</p>
                    </div>
                ) : error ? (
                    <div className="text-center py-12 text-destructive flex flex-col items-center gap-3">
                        <AlertTriangle className="w-8 h-8" />
                        <p>Could not load maintenance records: {error.message}</p>
                        <Button variant="outline" onClick={() => void refetch()}>Retry</Button>
                    </div>
                ) : paginatedRecords.length === 0 ? (
                    <div className="text-center py-12 text-muted-foreground flex flex-col items-center gap-3">
                        <Wrench className="w-12 h-12 opacity-20" />
                        <p>No maintenance records found</p>
                    </div>
                ) : (
                    <>
                        <div className="overflow-x-auto rounded-xl border border-border">
                            <table className="w-full text-sm">
                                <thead className="bg-muted/50">
                                    <tr className="border-b border-border">
                                        <th className="text-left py-3 px-4 font-semibold text-foreground">#</th>
                                        <th className="text-left py-3 px-4 font-semibold text-foreground">Vehicle</th>
                                        <th className="text-left py-3 px-4 font-semibold text-foreground">Title/Source</th>
                                        <th className="text-left py-3 px-4 font-semibold text-foreground">Type</th>
                                        <th className="text-left py-3 px-4 font-semibold text-foreground">Priority</th>
                                        <th className="text-left py-3 px-4 font-semibold text-foreground">Scheduled</th>
                                        <th className="text-left py-3 px-4 font-semibold text-foreground">Technician</th>
                                        <th className="text-right py-3 px-4 font-semibold text-foreground">Cost</th>
                                        <th className="text-left py-3 px-4 font-semibold text-foreground">Status</th>
                                        <th className="text-left py-3 px-4 font-semibold text-foreground">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border bg-card">
                                    {paginatedRecords.map((record) => (
                                        <tr
                                            key={record.id}
                                            className={cn(
                                                'hover:bg-muted/30 transition-colors',
                                                record.status === 'requested' && 'bg-accent/10'
                                            )}
                                        >
                                            <td className="py-3 px-4">
                                                <div className="font-mono text-xs font-bold text-foreground">{record.record_number}</div>
                                                {record.job_card_number && <div className="text-xs font-medium text-primary">Job Card: {record.job_card_number}</div>}
                                                <div className="text-xs text-muted-foreground">
                                                    {new Date(record.created_at).toLocaleDateString()}
                                                </div>
                                            </td>
                                            <td className="py-3 px-4">
                                                {record.vehicles ? (
                                                    <Link href={`/vehicles/${record.vehicle_id}`} className="text-primary hover:underline">
                                                        <div className="font-mono text-xs font-bold text-foreground">{record.vehicles.plate_number}</div>
                                                        <div className="text-xs text-muted-foreground">{record.vehicles.make} {record.vehicles.model}</div>
                                                    </Link>
                                                ) : (
                                                    <span className="text-muted-foreground">N/A</span>
                                                )}
                                                {record.trailers && (
                                                    <div className="mt-1">
                                                        <Link href={`/vehicles/${record.trailer_id}`} className="text-primary hover:underline">
                                                            <div className="font-mono text-xs font-bold text-foreground">{record.trailers.plate_number}</div>
                                                            <div className="text-xs text-muted-foreground">{record.trailers.make} {record.trailers.model} {record.trailers.trailer_sub_type ? `(${record.trailers.trailer_sub_type})` : ''}</div>
                                                        </Link>
                                                    </div>
                                                )}
                                            </td>
                                            <td className="py-3 px-4 text-foreground font-medium">
                                                {record.title}
                                                {record.customer_company_name && <div className="text-xs font-normal text-muted-foreground">{record.customer_company_name}</div>}
                                            </td>
                                            <td className="py-3 px-4">
                                                <Badge variant="outline" className="text-xs border-border">{record.type}</Badge>
                                            </td>
                                            <td className="py-3 px-4">
                                                <Badge className={cn('text-xs', getPriorityColor(record.priority))}>
                                                    {record.priority}
                                                </Badge>
                                            </td>
                                            <td className="py-3 px-4 text-xs text-muted-foreground">{record.scheduled_date ? new Date(record.scheduled_date).toLocaleDateString() : '-'}</td>
                                            <td className="py-3 px-4 text-xs text-muted-foreground">{record.technician || '-'}</td>
                                            <td className="py-3 px-4 text-right text-xs font-mono text-foreground">
                                                {record.actual_cost ? format(record.actual_cost) : (record.estimated_cost ? format(record.estimated_cost) : '-')}
                                            </td>
                                            <td className="py-3 px-4">
                                                <Badge className={cn('text-xs', getStatusColor(record.status))}>
                                                    {record.status.replace('_', ' ')}
                                                </Badge>
                                            </td>
                                            <td className="py-3 px-4">
                                                <Link href={`/maintenance/${record.id}`}>
                                                    <Button variant="ghost" size="sm" className="h-8 w-8 p-0 hover:bg-muted">
                                                        {record.status === 'requested' ? (
                                                            <Eye className="w-4 h-4 text-primary" />
                                                        ) : (
                                                            <Edit className="w-4 h-4 text-primary" />
                                                        )}
                                                    </Button>
                                                </Link>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        {/* Pagination */}
                        <div className="mt-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 pb-4">
                            <div className="flex items-center gap-4">
                                <Select value={pageSize.toString()} onValueChange={(val) => { setPageSize(parseInt(val)); setCurrentPage(1); }}>
                                    <SelectTrigger className="w-32">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="10">10 per page</SelectItem>
                                        <SelectItem value="20">20 per page</SelectItem>
                                        <SelectItem value="25">25 per page</SelectItem>
                                        <SelectItem value="50">50 per page</SelectItem>
                                    </SelectContent>
                                </Select>
                                <span className="text-sm text-muted-foreground">
                                    Showing {(currentPage - 1) * pageSize + 1} to {Math.min(currentPage * pageSize, records.length)} of {records.length}
                                </span>
                            </div>
                            <div className="flex gap-2">
                                <Button
                                    variant="outline"
                                    disabled={currentPage === 1}
                                    onClick={() => setCurrentPage(p => p - 1)}
                                >
                                    Previous
                                </Button>
                                <Button
                                    variant="outline"
                                    disabled={currentPage === totalPages}
                                    onClick={() => setCurrentPage(p => p + 1)}
                                >
                                    Next
                                </Button>
                            </div>
                        </div>
                    </>
                )}
            </SectionCard>
        </div>
    );
}
