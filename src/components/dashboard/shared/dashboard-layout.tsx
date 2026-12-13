"use client";

/**
 * StatCard and DataTable used by the AI analysis dashboard. (The old
 * DashboardLayout shell, with search/filter controls wired to nothing, was
 * removed; role dashboards use RoleDashboard + RoleHero instead.)
 */
import Link from "next/link";
import { Eye, Edit, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

interface StatCardProps {
  title: string;
  value: string | number;
  icon: React.ComponentType<{ className?: string }>;
  color: string;
  bgColor: string;
  trend?: number;
  link?: string;
}

export function StatCard({
  title,
  value,
  icon: Icon,
  color,
  bgColor,
  trend,
  link,
}: StatCardProps) {
  const content = (
    <div
      className="bg-card border border-border rounded-xl p-4 transition-all hover:border-primary/40 hover:shadow-md flex flex-col justify-between h-full min-h-[110px]"
    >
      <div className="flex items-center justify-between mb-2">
        <div className={cn("p-2 rounded-lg shrink-0", bgColor)}>
          <Icon className={cn("size-5", color)} />
        </div>
        {trend !== undefined && (
          <span
            className={cn(
              "text-xs font-semibold px-2 py-0.5 rounded-full shrink-0",
              trend >= 0
                ? "bg-success/10 text-success"
                : "bg-destructive/10 text-destructive",
            )}
          >
            {trend >= 0 ? "↑" : "↓"} {Math.abs(trend)}%
          </span>
        )}
      </div>
      <div>
        <p className="text-xl sm:text-2xl font-black text-foreground truncate tracking-tight">{value}</p>
        <p className="text-[10px] text-muted-foreground uppercase tracking-widest font-bold mt-0.5 truncate">
          {title}
        </p>
      </div>
    </div>
  );

  if (link) {
    return <Link href={link}>{content}</Link>;
  }

  return content;
}

interface DataTableProps {
  columns: {
    key: string;
    label: string;
    render?: (row: any) => React.ReactNode;
  }[];
  data: any[];
  onDelete?: (id: string) => void;
  onEdit?: (row: any) => void;
  onView?: (row: any) => void;
}

export function DataTable({
  columns,
  data,
  onDelete,
  onEdit,
  onView,
}: DataTableProps) {
  return (
    <div className="bg-card border border-border rounded-xl shadow-sm overflow-hidden">
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 border-b border-border">
            {columns.map((col) => (
              <TableHead
                key={col.key}
                className="h-10 text-[10px] font-bold text-muted-foreground uppercase tracking-widest px-4"
              >
                {col.label}
              </TableHead>
            ))}
            {(onDelete || onEdit || onView) && (
              <TableHead className="h-10 text-right text-[10px] font-bold text-muted-foreground uppercase tracking-widest px-4">
                Actions
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.map((row, index) => (
            <TableRow key={row.id || index} className="hover:bg-muted/40 border-b border-border last:border-0 transition-colors">
              {columns.map((col) => (
                <TableCell key={col.key} className="py-2.5 px-4 text-sm text-foreground">
                  {col.render ? col.render(row) : row[col.key]}
                </TableCell>
              ))}
              {(onDelete || onEdit || onView) && (
                <TableCell className="text-right py-2 px-4">
                  <div className="flex items-center justify-end gap-1">
                    {onView && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        onClick={() => onView(row)}
                      >
                        <Eye className="size-3.5" />
                      </Button>
                    )}
                    {onEdit && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        onClick={() => onEdit(row)}
                      >
                        <Edit className="size-3.5" />
                      </Button>
                    )}
                    {onDelete && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 text-destructive hover:text-destructive/80"
                        onClick={() => onDelete(row.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    )}
                  </div>
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      </div>
    </div>
  );
}
