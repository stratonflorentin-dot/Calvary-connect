import 'server-only';

// Company AI agents. Each one is the shared company AI brain with a standing
// job (its "mission"): it looks records up live as the signed-in person
// (row-level security applies), never invents numbers, and can offer buttons
// that the person must confirm. Names, jobs and starter questions live in
// metadata.ts so the browser can show them.
import { AGENT_METADATA, type AgentMetadata } from '@/lib/ai-agents/metadata';
import { askCompanyBrain, type BrainAnswer, type BrainProfile, type BrainTurn } from '@/lib/company-brain';
import type { AiPage } from '@/lib/ai-tools';

export interface AgentEnv { db: any; profile: BrainProfile; pages: AiPage[] }

export interface AgentRunResult extends Partial<BrainAnswer> {
  status: 'ok' | 'error';
  summary: string;
}

export interface AiAgent extends AgentMetadata {
  run: (env: AgentEnv) => Promise<AgentRunResult>;
  chat: (env: AgentEnv, history: BrainTurn[], message: string) => Promise<BrainAnswer>;
}

function build(meta: AgentMetadata): AiAgent {
  return {
    ...meta,
    async run(env) {
      const answer = await askCompanyBrain({ ...env, history: [], message: meta.runPrompt, focus: meta.mission, maxSteps: 7 });
      return { status: 'ok', summary: answer.text, ...answer };
    },
    chat(env, history, message) {
      return askCompanyBrain({ ...env, history, message, focus: meta.mission });
    },
  };
}

const AGENT_ROSTER: AiAgent[] = AGENT_METADATA.map(build);

export function getAgentById(id: string): AiAgent | undefined {
  return AGENT_ROSTER.find((a) => a.id === id);
}
