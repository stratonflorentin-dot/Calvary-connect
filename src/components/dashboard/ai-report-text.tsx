"use client";

// How the company AI's answers are shown: headings, lists, tables and bold
// from the model's markdown, and the "checked live" chips. Shared by the AI
// chat and the Company AI agents.
import type React from 'react';
import { Truck as TruckIcon, Users as UsersIcon, Receipt, FileSearch, Fuel as FuelIcon, Package as PackageIcon, Compass, Route as RouteIcon2, FileSignature, Gauge } from 'lucide-react';
import { cn } from '@/lib/utils';

export function renderInlineReportText(value: string) {
  // Models sometimes put HTML line breaks inside table cells.
  value = value.replace(/<br\s*\/?>/gi, ' · ');
  return value.split(/(\*\*[^*]+\*\*)/g).map((part, index) =>
    part.startsWith('**') && part.endsWith('**')
      ? <strong key={index}>{part.slice(2, -2)}</strong>
      : part,
  );
}

export function FormattedAiReport({ text }: { text: string }) {
  const lines = text.replace(/\r/g, '').split('\n');
  const blocks: React.ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index].trim();
    if (!line || /^---+$/.test(line)) { index += 1; continue; }

    if (line.startsWith('|') && index + 1 < lines.length && /^\|?\s*:?-{3,}/.test(lines[index + 1].trim())) {
      const rows = [line];
      let tableRowIndex = index + 2;
      while (tableRowIndex < lines.length && lines[tableRowIndex].trim().startsWith('|')) {
        rows.push(lines[tableRowIndex].trim());
        tableRowIndex += 1;
      }
      const cells = rows.map((row) => row.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()));
      const [header, ...body] = cells;
      blocks.push(
        <div key={`table-${index}`} className="my-3 overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-max border-collapse text-left text-xs">
            <thead className="bg-background/80"><tr>{header.map((cell, cellIndex) => <th key={cellIndex} className="border-b border-border px-3 py-2 font-semibold">{renderInlineReportText(cell)}</th>)}</tr></thead>
            <tbody>{body.map((row, rowIndex) => <tr key={rowIndex} className="odd:bg-background/30">{header.map((_, cellIndex) => <td key={cellIndex} className="border-b border-border/60 px-3 py-2 align-top">{renderInlineReportText(row[cellIndex] || '—')}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      index = tableRowIndex;
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const Heading = heading[1].length <= 2 ? 'h2' : 'h3';
      blocks.push(<Heading key={`heading-${index}`} className={cn("mt-3 font-bold text-foreground", Heading === 'h2' ? 'text-base' : 'text-sm')}>{renderInlineReportText(heading[2])}</Heading>);
      index += 1;
      continue;
    }

    const listType = /^\s*(?:[-*•]\s+|\d+[.)]\s+)/.test(lines[index]) ? 'list' : null;
    if (listType) {
      const items: string[] = [];
      const ordered = /^\s*\d+[.)]\s+/.test(lines[index]);
      while (index < lines.length && /^\s*(?:[-*•]\s+|\d+[.)]\s+)/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)/, '').trim());
        index += 1;
      }
      const List = ordered ? 'ol' : 'ul';
      blocks.push(<List key={`list-${index}`} className={cn("my-2 space-y-1 pl-5", ordered ? 'list-decimal' : 'list-disc')}>{items.map((item, itemIndex) => <li key={itemIndex}>{renderInlineReportText(item)}</li>)}</List>);
      continue;
    }

    const paragraph = [line];
    index += 1;
    while (index < lines.length && lines[index].trim() && !/^(#{1,4})\s+/.test(lines[index].trim()) && !/^\s*(?:[-*•]\s+|\d+[.)]\s+)/.test(lines[index]) && !(lines[index].trim().startsWith('|') && index + 1 < lines.length && /^\|?\s*:?-{3,}/.test(lines[index + 1].trim()))) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    blocks.push(<p key={`paragraph-${index}`} className="my-2">{renderInlineReportText(paragraph.join(' '))}</p>);
  }

  return <div className="space-y-1 text-[13px] leading-relaxed">{blocks}</div>;
}

// Icons for the "checked live" chips under each answer.
export const LOOKUP_META: Record<string, { label: string; icon: any }> = {
  find_trips: { label: 'Trips', icon: RouteIcon2 },
  find_vehicles: { label: 'Fleet', icon: TruckIcon },
  find_people: { label: 'People', icon: UsersIcon },
  find_invoices: { label: 'Invoices', icon: Receipt },
  find_requests: { label: 'Requests', icon: FileSearch },
  fuel_summary: { label: 'Fuel', icon: FuelIcon },
  low_stock: { label: 'Stock', icon: PackageIcon },
  find_contracts: { label: 'Contracts', icon: FileSignature },
  driver_scorecard: { label: 'Driver scores', icon: Gauge },
  system_guide: { label: 'System guide', icon: Compass },
};
