/**
 * Runs the eval cases against a model, the same way POST /api/agent calls it: the real system prompt built
 * from the clamped context, the real tool list, the same token cap.
 */
import { buildSystemPrompt } from "../prompts";
import { HOMEGENTIC_TOOLS } from "../tools";
import { sanitiseContext } from "../src/agentContext";
import type { AIProvider, CompleteWithToolsParams } from "../provider";
import { BASE_CONTEXT, EVAL_PRINCIPAL, type EvalCase } from "./cases";
import { gradeTurn } from "./grade";

export function buildEvalRequest(c: EvalCase): CompleteWithToolsParams {
  const context = sanitiseContext({ ...BASE_CONTEXT, ...c.context }, EVAL_PRINCIPAL);
  return {
    system: buildSystemPrompt(context),
    tools: HOMEGENTIC_TOOLS,
    messages: [...(c.before ?? []), { role: "user", content: c.user }, ...(c.after ?? [])],
    maxTokens: 1024,
  };
}

export interface CaseResult {
  id: string;
  run: number;
  pass: boolean;
  reasons: string[];
}

export interface EvalReport {
  runs: number;
  failed: number;
  results: CaseResult[];
}

/** Each case `repeat` times, one at a time (the model answers differently run to run). */
export async function runEvals(model: AIProvider, cases: EvalCase[], repeat: number): Promise<EvalReport> {
  const results: CaseResult[] = [];
  for (let run = 1; run <= repeat; run++) {
    for (const c of cases) {
      try {
        const g = gradeTurn(c, await model.completeWithTools(buildEvalRequest(c)));
        results.push({ id: c.id, run, ...g });
      } catch (e) {
        results.push({
          id: c.id,
          run,
          pass: false,
          reasons: [`model call failed: ${e instanceof Error ? e.message : String(e)}`],
        });
      }
    }
  }
  return { runs: results.length, failed: results.filter((r) => !r.pass).length, results };
}

export function formatReport(r: EvalReport): string {
  const lines = r.results.map(
    (x) => `${x.pass ? "PASS" : "FAIL"}  ${x.id} (run ${x.run})${x.pass ? "" : `: ${x.reasons.join("; ")}`}`,
  );
  return [...lines, "", `${r.runs} runs, ${r.failed} failed`].join("\n");
}
