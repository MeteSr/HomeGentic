/**
 * One question → one answer, for the assistant sheet.
 *
 * Sends the question with live context (the active property and its jobs, or
 * the contractor's leads) to the voice Worker's /api/agent, identified by the
 * auth canister's session token and marked as coming from the phone, so the
 * Worker offers only the tools the phone runs (MOBILE_ASSISTANT_TOOLS). The
 * app runs the lookups, and runs each change only after the user approves it
 * on the approval card (ease-of-use step 5): Approve, or a typed or spoken
 * "yes" for everyday changes; money and anything that replaces what's on file
 * need the tap. Anything else is answered as unavailable on mobile.
 */
import { useCallback, useRef, useState } from "react";
import * as Speech from "expo-speech";
import { ASSISTANT_TOOL_SCOPES, MOBILE_ASSISTANT_TOOLS } from "@homegentic/shared/capabilities";
import {
  approvalReply,
  describeApproval,
  type ApprovalDetails,
  type ApprovalHome,
} from "@homegentic/shared/approvalDetails";
import {
  AgentContext,
  AgentMessage,
  AgentResponse,
  buildAgentMessage,
  callAgent,
  newQuestionId,
} from "../services/agentService";
import { getAgentSessionToken } from "../services/agentSession";
import { runAssistantTool } from "../services/assistantTools";

export type AssistantStatus = "idle" | "thinking" | "answered" | "error";

export interface AssistantLink {
  href: string;
  label: string;
}

const MAX_TURNS = 5;

const NOT_ON_MOBILE =
  "This action isn't available from the mobile app yet. Answer from the context you have, or tell the user to finish it on homegentic.app.";
const DECLINED = "The user declined this action. Do not retry it unless they ask.";

/** Asks the user about one change; resolves true when they approve it. */
export type ConfirmChange = (name: string, input: Record<string, unknown>) => Promise<boolean>;

/** A change the phone runs: it waits on the card. (One it doesn't run is answered as unavailable, without a card.) */
const needsApproval = (name: string) => MOBILE_ASSISTANT_TOOLS.has(name) && ASSISTANT_TOOL_SCOPES[name] !== "read";

function linkFrom(result: unknown): AssistantLink | null {
  const link = (result as { data?: { link?: { href?: unknown; label?: unknown } } } | null)?.data?.link;
  return link && typeof link.href === "string" && typeof link.label === "string" ? { href: link.href, label: link.label } : null;
}

/**
 * One tool round: lookups run on the phone (services/assistantTools.ts), a
 * change runs only once `confirm` says the user approved it, and any other
 * tool is answered as unavailable, so nothing changes without the card.
 */
export async function toolResults(
  response: Extract<AgentResponse, { type: "tool_calls" }>,
  confirm: ConfirmChange = async () => false,
  onLink?: (link: AssistantLink) => void,
): Promise<AgentMessage[]> {
  const content = [];
  for (const tc of response.toolCalls) {
    const input = tc.input ?? {};
    if (needsApproval(tc.name) && !(await confirm(tc.name, input))) {
      content.push({ type: "tool_result", tool_use_id: tc.id, is_error: true, content: DECLINED });
      continue;
    }
    let result;
    try {
      result = await runAssistantTool(tc.name, input);
    } catch {
      content.push({ type: "tool_result", tool_use_id: tc.id, is_error: true, content: "Couldn't look that up just now. Say so rather than guessing." });
      continue;
    }
    const link = linkFrom(result);
    if (link) onLink?.(link);
    content.push(
      result === null
        ? { type: "tool_result", tool_use_id: tc.id, is_error: true, content: NOT_ON_MOBILE }
        : { type: "tool_result", tool_use_id: tc.id, content: JSON.stringify(result) },
    );
  }
  return [{ role: "user", content }];
}

export function useAssistant(
  buildContext: () => Promise<AgentContext>,
  /** Called after every attempt — used to refresh the AI-call meter. */
  onSettled?: () => void,
) {
  const [status, setStatus]     = useState<AssistantStatus>("idle");
  const [question, setQuestion] = useState<string | null>(null);
  const [answer, setAnswer]     = useState<string>("");
  const [error, setError]       = useState<string | null>(null);
  const [approval, setApproval] = useState<ApprovalDetails | null>(null);
  const [approvalHint, setApprovalHint] = useState<string | null>(null);
  const [link, setLink]         = useState<AssistantLink | null>(null);
  const runId = useRef(0);
  const settle = useRef<((approved: boolean) => void) | null>(null);
  const approvalRef = useRef<ApprovalDetails | null>(null);

  const answerApproval = useCallback((approved: boolean) => {
    const done = settle.current;
    settle.current = null;
    approvalRef.current = null;
    setApproval(null);
    setApprovalHint(null);
    done?.(approved);
  }, []);

  const approve = useCallback(() => answerApproval(true), [answerApproval]);
  const decline = useCallback(() => answerApproval(false), [answerApproval]);

  const ask = useCallback(async (text: string, opts: { spoken?: boolean } = {}) => {
    if (!text.trim()) return;
    // While the card is up, what the user types or says answers it.
    const card = approvalRef.current;
    if (card) {
      const reply = approvalReply(text);
      if (reply === "no") answerApproval(false);
      else if (reply === "yes" && !card.tapOnly) answerApproval(true);
      else setApprovalHint(card.tapOnly ? "This change needs you to tap Approve." : "Tap Approve or Cancel, or say yes or no.");
      return;
    }
    const run = ++runId.current;
    setQuestion(text.trim());
    setAnswer("");
    setError(null);
    setLink(null);
    setStatus("thinking");
    Speech.stop();
    try {
      const [token, base] = await Promise.all([getAgentSessionToken(), buildContext()]);
      const context: AgentContext = { ...base, surface: "mobile" };
      const homes: ApprovalHome[] = (context.properties ?? []).map((p) => ({ id: p.id, address: p.address }));
      const confirm: ConfirmChange = (name, input) =>
        new Promise<boolean>((resolve) => {
          if (run !== runId.current) return resolve(false);
          const details = describeApproval(name, input, homes);
          approvalRef.current = details;
          settle.current = resolve;
          setApprovalHint(null);
          setApproval(details);
        });
      let history: AgentMessage[] = [buildAgentMessage(text)];
      const questionId = newQuestionId();
      let response = await callAgent(history, context, token, questionId);
      for (let turn = 1; response.type === "tool_calls" && turn < MAX_TURNS; turn++) {
        history = [...history, response.assistantMessage, ...(await toolResults(response, confirm, setLink))];
        if (run !== runId.current) return;
        response = await callAgent(history, context, token, questionId);
      }
      if (run !== runId.current) return;
      if (response.type === "answer") {
        setAnswer(response.text);
        setStatus("answered");
        if (opts.spoken && response.text) Speech.speak(response.text, { language: "en-US" });
      } else {
        setError(response.type === "error" ? response.message : "The assistant couldn't finish that. Try asking another way.");
        setStatus("error");
      }
    } catch {
      if (run !== runId.current) return;
      setError("Couldn't reach the assistant. Check your connection and try again.");
      setStatus("error");
    }
    onSettled?.();
  }, [buildContext, onSettled, answerApproval]);

  const reset = useCallback(() => {
    runId.current++;
    answerApproval(false);
    Speech.stop();
    setStatus("idle");
    setQuestion(null);
    setAnswer("");
    setError(null);
    setLink(null);
  }, [answerApproval]);

  return { status, question, answer, error, approval, approvalHint, link, ask, approve, decline, reset };
}
