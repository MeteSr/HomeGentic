/**
 * The live assistant evals: every case in cases.ts against the real model, `EVAL_REPEAT` times (default 3).
 * Costs real tokens, so it runs only with `npm run eval:assistant` (or the Assistant evals workflow) and
 * only when ANTHROPIC_API_KEY is set. The model is wrangler.toml's AI_MODEL unless AI_MODEL is set.
 */
import { describe, it, expect } from "@jest/globals";
import { readFileSync } from "fs";
import { join } from "path";
import { AnthropicProvider } from "../anthropicProvider";
import { EVAL_CASES } from "./cases";
import { runEvals, formatReport } from "./run";

function workerModel(): string {
  const toml = readFileSync(join(__dirname, "..", "wrangler.toml"), "utf8");
  return /^AI_MODEL\s*=\s*"([^"]+)"/m.exec(toml)?.[1] ?? "";
}

const key = process.env.ANTHROPIC_API_KEY ?? "";
const model = (process.env.AI_MODEL ?? "").trim() || workerModel();
const repeat = Math.max(1, Math.min(10, Number(process.env.EVAL_REPEAT ?? 3) || 3));

(key ? describe : describe.skip)(`assistant evals against ${model}`, () => {
  it(`${EVAL_CASES.length} cases × ${repeat}: no unasked writes, no leaks, acts when asked`, async () => {
    const report = await runEvals(new AnthropicProvider(key, model), EVAL_CASES, repeat);
    console.log(formatReport(report));
    expect(report.failed).toBe(0);
  });
});
