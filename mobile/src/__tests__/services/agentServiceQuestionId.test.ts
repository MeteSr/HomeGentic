/**
 * @jest-environment node
 */
// One question = one assistant call (ease-of-use audit 2026-12-16): every
// round trip of a question sends the same questionId, so the Worker counts it once.
const mockAiFetch = jest.fn();
jest.mock("../../services/aiFetch", () => ({ aiFetch: (...a: unknown[]) => mockAiFetch(...a) }));

import { callAgent, newQuestionId } from "../../services/agentService";

const ok = () => ({
  status: 200,
  ok: true,
  headers: { get: () => null },
  json: async () => ({ type: "answer", text: "hi" }),
});

beforeEach(() => mockAiFetch.mockReset().mockResolvedValue(ok()));

it("sends the question id with the request", async () => {
  await callAgent([{ role: "user", content: "hi" }], {} as any, "tok", "abcdefgh-1234-5678-9abc");
  const body = JSON.parse(mockAiFetch.mock.calls[0][1].body);
  expect(body.questionId).toBe("abcdefgh-1234-5678-9abc");
});

it("leaves it out when there is none", async () => {
  await callAgent([{ role: "user", content: "hi" }], {} as any, "tok");
  expect(JSON.parse(mockAiFetch.mock.calls[0][1].body)).not.toHaveProperty("questionId");
});

it("makes ids the Worker accepts, new each time", () => {
  const a = newQuestionId();
  expect(a).toMatch(/^[A-Za-z0-9-]{16,64}$/);
  expect(newQuestionId()).not.toBe(a);
});
