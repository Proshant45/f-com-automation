import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { readAccountHash, VerifyEmail } from "./AccountAccess.tsx";
import { RegistrationButton } from "./Onboarding.tsx";
import { StaffWorkspace } from "./StaffWorkspace.tsx";

const token = "synthetic-account-link-token";
function clientWithSession(signedIn: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(
    ["staff-session"],
    signedIn
      ? {
          user: { id: "synthetic-staff", name: "Synthetic Staff", emailVerified: false },
          merchants: [],
        }
      : null,
  );
  return client;
}

function renderWorkspace(hash: string, client: QueryClient) {
  // Server rendering needs only the location read by the component's initializer.
  // No browser events, DOM interactions or visual acceptance are simulated here.
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { hash, pathname: "/", search: "" } },
  });
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <StaffWorkspace />
      </QueryClientProvider>,
    );
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

test("account links decode valid tokens and handle malformed, empty and oversized fragments", () => {
  expect(readAccountHash(`#reset=${encodeURIComponent(token)}`)).toEqual({ kind: "reset", token });
  expect(readAccountHash(`#verify=${encodeURIComponent(token)}`)).toEqual({
    kind: "verify",
    token,
  });
  expect(readAccountHash("#other=value")).toBeNull();
  for (const hash of [
    "#reset=%",
    "#verify=%E0%A4%A",
    "#reset=",
    "#verify=",
    `#reset=${"a".repeat(201)}`,
    `#verify=${"a".repeat(4001)}`,
  ]) {
    expect(readAccountHash(hash)).toEqual({ kind: "invalid" });
  }
});

test.each([true, false])("account links take priority with signed-in=%s", (signedIn) => {
  const client = clientWithSession(signedIn);
  try {
    const verification = renderWorkspace(`#verify=${token}`, client);
    expect(verification).toContain("Email verification");
    expect(verification).toContain("Continue to workspace");
    expect(verification).not.toContain("No merchant access");
    expect(renderWorkspace(`#reset=${token}`, client)).toContain("Choose a new password");
  } finally {
    client.clear();
  }
});

test("account links render without waiting for session availability", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    expect(renderWorkspace(`#verify=${token}`, client)).toContain("Email verification");
    await expect(
      client.fetchQuery({
        queryKey: ["staff-session"],
        queryFn: async () => {
          throw new Error("Synthetic session failure");
        },
      }),
    ).rejects.toThrow("Synthetic session failure");
    expect(renderWorkspace(`#reset=${token}`, client)).toContain("Choose a new password");
  } finally {
    client.clear();
  }
});

test("malformed links show a recoverable error instead of crashing the workspace", () => {
  const client = clientWithSession(true);
  try {
    const html = renderWorkspace("#verify=%", client);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Account link unavailable");
    expect(html).toContain("Continue to workspace");
  } finally {
    client.clear();
  }
});

test("new accounts see workspace creation only after verification", () => {
  const client = clientWithSession(true);
  try {
    const unverified = renderWorkspace("", client);
    expect(unverified).toContain("Verify your email to get started");
    expect(unverified).not.toContain('id="workspace-name"');
    client.setQueryData(["staff-session"], {
      user: { id: "synthetic-staff", name: "Synthetic Staff", emailVerified: true },
      merchants: [],
    });
    const verified = renderWorkspace("", client);
    expect(verified).toContain("Create your workspace");
    expect(verified).toContain('id="workspace-name"');
    expect(verified).not.toContain("Verify your email to get started");
  } finally {
    client.clear();
  }
});

test.each([true, false])("registration entry follows current availability=%s", (available) => {
  const client = clientWithSession(false);
  client.setQueryData(["registration-status"], { available });
  try {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <RegistrationButton onClick={() => {}} />
      </QueryClientProvider>,
    );
    expect(html.includes("Create an account")).toBe(available);
  } finally {
    client.clear();
  }
});

test.each(["success", "error"])(
  "verification %s offers a route back to the workspace",
  async (status) => {
    const client = clientWithSession(false);
    try {
      if (status === "success") client.setQueryData(["account-verification", token], true);
      else
        await expect(
          client.fetchQuery({
            queryKey: ["account-verification", token],
            queryFn: async () => {
              throw new Error("That link is invalid or expired. Request a new one.");
            },
          }),
        ).rejects.toThrow("invalid or expired");
      const html = renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <VerifyEmail token={token} onDone={() => {}} />
        </QueryClientProvider>,
      );
      expect(html).toContain("Continue to workspace");
      if (status === "success") expect(html).toContain("Email verified.");
      else {
        expect(html).toContain('role="alert"');
        expect(html).toContain("Try again");
      }
    } finally {
      client.clear();
    }
  },
);
