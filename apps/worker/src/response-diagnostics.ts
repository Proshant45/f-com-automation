import type { ResponseRunEvent } from "@fcom/agent/response";
import { createLoggerOptions, type LogLevel } from "@fcom/config";
import pino, { type DestinationStream } from "pino";

export function createResponseDiagnostics(level: LogLevel, destination?: DestinationStream) {
  const options = createLoggerOptions(level);
  const logger = destination ? pino(options, destination) : pino(options);
  return (event: ResponseRunEvent & { conversationId: string; runId: string }) => {
    // Select fields deliberately: runtime telemetry never records message text,
    // model output, catalog/tool arguments, product IDs, headers or credentials.
    logger.child({ conversationId: event.conversationId, runId: event.runId }).info(
      {
        operation: event.operation,
        attempt: event.attempt,
        tool: event.tool,
        outcome: event.outcome,
        durationMs: event.durationMs,
        failure: event.failure,
      },
      "Response operation completed",
    );
  };
}
