import { expect, test } from "bun:test";
import { initialWorkspaceView, siteView } from "./site-routes.ts";

test("public pages and account-link fragments have distinct entry points", () => {
  expect(siteView("/", "")).toBe("home");
  expect(siteView("/", "#faq")).toBe("home");
  expect(siteView("/demo", "")).toBe("demo");
  expect(siteView("/workspace", "")).toBe("workspace");
  expect(siteView("/", "#verify=abcdefghijklmnopqrstuvwxyz")).toBe("workspace");
  expect(siteView("/", "#reset=abcdefghijklmnopqrstuvwxyz")).toBe("workspace");
  expect(siteView("/", "#verify=%")).toBe("workspace");
});

test("only an explicit inbox link changes the default workspace view", () => {
  expect(initialWorkspaceView("")).toBe("agent");
  expect(initialWorkspaceView("?view=inbox")).toBe("inbox");
  expect(initialWorkspaceView("?view=team")).toBe("agent");
});
