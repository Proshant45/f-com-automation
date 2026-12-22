import { expect, test } from "bun:test";
import { readMessengerEnvironment, readPageEnvironment } from "./index.ts";

test("Messenger stays disabled without configuration and fails closed on partial setup", () => {
  expect(readMessengerEnvironment({})).toBeNull();
  for (const partial of [
    { META_APP_ID: "123" },
    { META_APP_SECRET: "synthetic-private-secret" },
    { META_WEBHOOK_VERIFY_TOKEN: "synthetic-private-token" },
  ]) {
    expect(() => readMessengerEnvironment(partial)).toThrow("Invalid Messenger configuration");
    try {
      readMessengerEnvironment(partial);
    } catch (error) {
      expect(String(error)).not.toContain("synthetic-private");
    }
  }
  const webhook = {
    META_APP_ID: "123",
    META_APP_SECRET: "synthetic-private-secret",
    META_WEBHOOK_VERIFY_TOKEN: "synthetic-private-verification-token",
  };
  expect(readMessengerEnvironment(webhook)).toEqual(webhook);
  expect(() => readPageEnvironment(webhook)).toThrow("Invalid Page configuration");
  const page = {
    ...webhook,
    META_PAGE_ID: "456",
    META_PAGE_ACCESS_TOKEN: "synthetic-token",
    META_GRAPH_VERSION: "v99.0",
  };
  expect(readPageEnvironment(page)).toEqual(page);
  expect(() => readPageEnvironment({ ...page, META_GRAPH_VERSION: "latest" })).toThrow(
    "Invalid Page configuration",
  );
});
