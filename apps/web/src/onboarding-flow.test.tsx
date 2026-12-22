import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { AcceptInvitation } from "./AcceptInvitation.tsx";
import { ForgotPassword, ResetPassword } from "./AccountAccess.tsx";
import { CreateWorkspace, RegisterAccount } from "./Onboarding.tsx";
import { StaffWorkspace } from "./StaffWorkspace.tsx";

function createClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function withProvider(element: React.ReactElement, client = createClient()) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { hash: "", pathname: "/", search: "" },
      addEventListener: () => {},
      removeEventListener: () => {},
      history: { replaceState: () => {} },
    },
  });
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>{element}</QueryClientProvider>,
    );
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

test("onboarding and auth forms disable native browser validation via noValidate", () => {
  const registerHtml = withProvider(<RegisterAccount onCancel={() => {}} />);
  expect(registerHtml.toLowerCase()).toContain("novalidate");
  expect(registerHtml).toContain("Create your account");

  const workspaceHtml = withProvider(<CreateWorkspace onCreated={async () => {}} />);
  expect(workspaceHtml.toLowerCase()).toContain("novalidate");
  expect(workspaceHtml).toContain("Create your workspace");

  const signInClient = createClient();
  signInClient.setQueryData(["staff-session"], null);
  const signInHtml = withProvider(<StaffWorkspace />, signInClient);
  expect(signInHtml.toLowerCase()).toContain("novalidate");
  expect(signInHtml).toContain("Sign in to your workspace");

  const acceptHtml = withProvider(<AcceptInvitation onCancel={() => {}} />);
  expect(acceptHtml.toLowerCase()).toContain("novalidate");
  expect(acceptHtml).toContain("Accept a staff invitation");

  const forgotHtml = withProvider(<ForgotPassword onCancel={() => {}} />);
  expect(forgotHtml.toLowerCase()).toContain("novalidate");
  expect(forgotHtml).toContain("Reset your password");

  const resetHtml = withProvider(<ResetPassword token="valid-token-12345678" onDone={() => {}} />);
  expect(resetHtml.toLowerCase()).toContain("novalidate");
  expect(resetHtml).toContain("Choose a new password");
});

test("RegisterAccount form includes accessible input fields and descriptions", () => {
  const html = withProvider(<RegisterAccount onCancel={() => {}} />);
  expect(html).toContain('id="signup-name"');
  expect(html).toContain('id="signup-email"');
  expect(html).toContain('id="signup-password"');
  expect(html).toContain("Use 12 to 128 characters");
  expect(html).toContain("Back to sign in");
});

test("CreateWorkspace form includes business name field and owner policy note", () => {
  const html = withProvider(<CreateWorkspace onCreated={async () => {}} />);
  expect(html).toContain('id="workspace-name"');
  expect(html).toContain("You will be the owner");
  expect(html).toContain("Create workspace");
});
