import { expect, mock, test } from "bun:test";
import pg from "pg";
import { createPostgresCheckpointer } from "./index.ts";

test("reports idle checkpoint connection failures without throwing or forwarding driver details", async () => {
  const onError = mock(() => {});
  const saver = createPostgresCheckpointer("postgresql://unused/test", onError);
  try {
    // Simulate the driver's idle-connection event without opening a network connection.
    const pool: unknown = Reflect.get(saver, "pool");
    if (!(pool instanceof pg.Pool)) throw new Error("Checkpoint driver pool changed");
    expect(() => pool.emit("error", new Error("connection detail: secret"))).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith();
  } finally {
    await saver.end();
  }
});
