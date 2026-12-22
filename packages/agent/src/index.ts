import type { BaseCheckpointSaver } from "@langchain/langgraph";
import { Annotation, END, interrupt, START, StateGraph } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
import { z } from "zod";

export { Command, MemorySaver } from "@langchain/langgraph";

const ProbeState = Annotation.Root({
  probeId: Annotation<string>(),
  verified: Annotation<boolean>(),
});

// Infrastructure diagnostic only. This graph never calls a model or commerce tool.
export function createCheckpointProbe(checkpointer: BaseCheckpointSaver) {
  return new StateGraph(ProbeState)
    .addNode("await_confirmation", (state) => {
      const response: unknown = interrupt({ probeId: state.probeId, kind: "checkpoint_probe" });
      const confirmed = z.object({ probeId: z.uuid(), confirmed: z.literal(true) }).parse(response);
      if (confirmed.probeId !== state.probeId) throw new Error("Probe confirmation does not match");
      return { verified: true };
    })
    .addEdge(START, "await_confirmation")
    .addEdge("await_confirmation", END)
    .compile({ checkpointer });
}

export function createPostgresCheckpointer(connectionString: string, onPoolError: () => void) {
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
  });
  // Idle connection failures are emitted outside graph invocation promises.
  // Report without forwarding driver errors that could include connection details.
  pool.on("error", () => onPoolError());
  return new PostgresSaver(pool);
}
