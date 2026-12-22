import { expect, test } from "bun:test";
import { localOriginRedirect } from "./dev-origin.ts";

const origin = "http://localhost:5173";
const navigation = {
  method: "GET",
  url: "/?view=inbox",
  headers: { host: "127.0.0.1:5173", accept: "text/html,application/xhtml+xml" },
};

test("loopback page navigation redirects to the configured sign-in origin", () => {
  expect(localOriginRedirect(origin, navigation)).toBe(`${origin}/?view=inbox`);
  expect(
    localOriginRedirect(origin, {
      ...navigation,
      headers: { ...navigation.headers, host: "[::1]:5173" },
    }),
  ).toBe(`${origin}/?view=inbox`);
  expect(
    localOriginRedirect("http://127.0.0.1:5173", {
      ...navigation,
      headers: { ...navigation.headers, host: "localhost:5173" },
    }),
  ).toBe("http://127.0.0.1:5173/?view=inbox");
});

test("canonical navigation, authentication posts and API reads are not redirected", () => {
  expect(
    localOriginRedirect(origin, {
      ...navigation,
      headers: { ...navigation.headers, host: "localhost:5173" },
    }),
  ).toBeUndefined();
  expect(
    localOriginRedirect(origin, {
      ...navigation,
      method: "POST",
      url: "/api/auth/sign-in/email",
    }),
  ).toBeUndefined();
  expect(
    localOriginRedirect(origin, {
      ...navigation,
      url: "/api/session",
      headers: { ...navigation.headers, accept: "*/*" },
    }),
  ).toBeUndefined();
});

test("untrusted hosts, ports, redirect paths and non-local configurations are ignored", () => {
  for (const host of [
    "evil.example:5173",
    "127.0.0.1:6000",
    "localhost.evil.example:5173",
    "invalid host",
  ]) {
    expect(
      localOriginRedirect(origin, { ...navigation, headers: { ...navigation.headers, host } }),
    ).toBeUndefined();
  }
  expect(localOriginRedirect(origin, { ...navigation, url: "//evil.example/" })).toBeUndefined();
  for (const appOrigin of [
    undefined,
    "invalid",
    "https://shop.example",
    "http://localhost:5173/path",
  ]) {
    expect(localOriginRedirect(appOrigin, navigation)).toBeUndefined();
  }
});
