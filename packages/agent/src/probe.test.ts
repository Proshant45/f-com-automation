import { describe, expect, test } from "bun:test";
import { Command, createCheckpointProbe, MemorySaver } from "./index.ts";

describe("checkpoint workflow", () => {
  test("pauses until confirmed and resumes through a new graph instance", async () => {
    const saver = new MemorySaver();
    const probeId = crypto.randomUUID();
    const config = { configurable: { thread_id: `probe:${probeId}` } };
    const first = createCheckpointProbe(saver);
    await first.invoke({ probeId, verified: false }, config);
    expect((await first.getState(config)).next).toEqual(["await_confirmation"]);

    const recovered = createCheckpointProbe(saver);
    await recovered.invoke(new Command({ resume: { probeId, confirmed: true } }), config);
    const state = await recovered.getState(config);
    expect(state.values.verified).toBe(true);
    expect(state.next).toEqual([]);
  });

  test("rejects confirmation for a different probe", async () => {
    const graph = createCheckpointProbe(new MemorySaver());
    const probeId = crypto.randomUUID();
    const config = { configurable: { thread_id: `probe:${probeId}` } };
    await graph.invoke({ probeId, verified: false }, config);
    await expect(
      graph.invoke(
        new Command({ resume: { probeId: crypto.randomUUID(), confirmed: true } }),
        config,
      ),
    ).rejects.toThrow("Probe confirmation does not match");
  });
});
