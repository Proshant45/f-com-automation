import { expect, test } from "bun:test";
import { createResponseDiagnostics } from "./response-diagnostics.ts";

test("response diagnostics retain timing and correlation without payload or credential fields", () => {
  const lines: string[] = [];
  const report = createResponseDiagnostics("info", {
    write: (line) => {
      lines.push(line);
    },
  });
  const event = {
    operation: "catalog" as const,
    attempt: 1,
    tool: "searchReadyStockProducts" as const,
    outcome: "error" as const,
    durationMs: 5000,
    failure: "catalog_unavailable" as const,
    conversationId: "synthetic-conversation",
    runId: "synthetic-run",
    text: "private-message",
    arguments: { query: "private-query" },
    apiKey: "private-key",
    proposal: "private-output",
  };
  report(event);
  expect(JSON.parse(lines.join(""))).toMatchObject({
    operation: "catalog",
    durationMs: 5000,
    failure: "catalog_unavailable",
    conversationId: event.conversationId,
    runId: event.runId,
  });
  for (const privateValue of [event.text, event.arguments.query, event.apiKey, event.proposal])
    expect(lines.join("")).not.toContain(privateValue);
});
