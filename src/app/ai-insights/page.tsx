"use client";


import { PageShell, PageHeader } from '@/components/shell';
import { useRole } from '@/hooks/use-role';
import { AIAnalysisDashboard } from '@/components/dashboard/ai-analysis-dashboard';
import { Sparkles } from 'lucide-react';

export default function AiInsightsPage() {
  const { role } = useRole();
  if (!role) return null;

  return (
    <PageShell width="wide">
      <PageHeader
        eyebrow="Intelligence"
        title="Ask the Company AI"
        subtitle="Ask anything about the company, typed or spoken, in English or Swahili. It reads live records and asks before changing anything."
        icon={Sparkles}
      />
      <AIAnalysisDashboard />
    </PageShell>
  );
}
