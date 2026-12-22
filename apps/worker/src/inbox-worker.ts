import { setTimeout } from "node:timers/promises";
import { errorDiagnostics } from "@fcom/config";
import type { createInbox } from "@fcom/inbox";

export async function consumeInbox(
  inbox: Pick<ReturnType<typeof createInbox>, "processNext">,
  signal: AbortSignal,
  reportFailure: (error: unknown) => void,
) {
  let consecutiveFailures = 0;
  while (!signal.aborted) {
    let delay = 1000;
    try {
      // Transactions finish before shutdown closes the pool. A crash rolls back
      // the assignment, leaving the receipt available to the next worker.
      if (await inbox.processNext()) delay = 0;
      consecutiveFailures = 0;
    } catch (error) {
      reportFailure(error);
      // Stop for operator/supervisor intervention rather than retrying a poison
      // receipt or unavailable database forever. Unassigned receipts remain durable.
      const { failureCategory } = errorDiagnostics(error);
      if (
        ![
          "database_connection",
          "database_timeout",
          "database_capacity",
          "database_retryable",
        ].includes(failureCategory) ||
        ++consecutiveFailures >= 5
      )
        throw error;
      delay = 5000;
    }
    if (delay && !signal.aborted) {
      try {
        await setTimeout(delay, undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }
  }
}
