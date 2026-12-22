import { expect, test } from "bun:test";
import {
  conversationListQuerySchema,
  type timelineCursorSchema,
  timelineQuerySchema,
} from "@fcom/contracts";

test("opaque timeline cursors validate their bounded timestamp, sequence and identity without accepting scope fields", () => {
  const cursor: ReturnType<typeof timelineCursorSchema.parse> = {
    at: "2026-11-02T01:02:03.123456Z",
    sequence: 3,
    id: "00000000-0000-4000-8000-000000000001",
    kind: "incoming",
  };
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  expect(timelineQuerySchema.parse({ cursor: encode(cursor) }).cursor).toEqual(cursor);
  for (const value of [
    { ...cursor, at: "invalid" },
    { ...cursor, sequence: -1 },
    { ...cursor, id: "not-a-uuid" },
    { ...cursor, kind: "unknown" },
    { ...cursor, merchantId: "another-merchant" },
  ])
    expect(timelineQuerySchema.safeParse({ cursor: encode(value) }).success).toBe(false);
  for (const value of ["invalid", "a".repeat(601), "<script>"])
    expect(timelineQuerySchema.safeParse({ cursor: value }).success).toBe(false);
});
test("conversation filters cannot supply an actor identity", () => {
  expect(conversationListQuerySchema.parse({ filter: "mine", userId: "spoofed" })).toEqual({
    offset: 0,
    filter: "mine",
  });
  expect(conversationListQuerySchema.parse({})).toEqual({ offset: 0, filter: "all" });
  expect(conversationListQuerySchema.safeParse({ filter: "unknown" }).success).toBe(false);
});
