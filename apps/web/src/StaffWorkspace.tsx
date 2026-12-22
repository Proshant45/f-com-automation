import { merchantAccessSchema, staffSessionSchema } from "@fcom/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AcceptInvitation } from "./AcceptInvitation.tsx";
import {
  ForgotPassword,
  InvalidAccountLink,
  ResetPassword,
  readAccountHash,
  VerificationRequest,
  VerifyEmail,
} from "./AccountAccess.tsx";
import { App } from "./App.tsx";
import { extractFieldErrors, signInFormSchema } from "./form-schemas.ts";
import { CreateWorkspace, RegistrationButton, RegistrationEntry } from "./Onboarding.tsx";
import { initialWorkspaceView, workspacePath } from "./site-routes.ts";

async function fetchSession(signal: AbortSignal) {
  const response = await fetch("/api/session", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error("Unable to check your session. Please try again.");
  return staffSessionSchema.parse(await response.json());
}

async function authenticate(operation: "sign-in/email" | "sign-out", body: Record<string, string>) {
  const response = await fetch(`/api/auth/${operation}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  if (response.ok) return;
  if (response.status === 429) throw new Error("Too many attempts. Wait a minute and try again.");
  if (response.status === 401) throw new Error("Email or password is incorrect.");
  throw new Error(
    operation === "sign-out"
      ? "Sign-out failed. Please try again."
      : "Sign-in is unavailable. Please try again.",
  );
}

export function StaffWorkspace() {
  const client = useQueryClient();
  const [selectedId, setSelectedId] = useState("");
  const [accepting, setAccepting] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [registering, setRegistering] = useState(
    () => new URLSearchParams(window.location.search).get("mode") === "register",
  );
  const [creating, setCreating] = useState(false);
  const [signInErrors, setSignInErrors] = useState<{ email?: string; password?: string }>({});
  const [accountLink, setAccountLink] = useState(() => readAccountHash(window.location.hash));
  useEffect(() => {
    const consumeLink = () => {
      const link = readAccountHash(window.location.hash);
      if (!link) return;
      setAccountLink(link);
      window.history.replaceState(null, "", workspacePath);
      setRegistering(false);
    };
    consumeLink();
    window.addEventListener("hashchange", consumeLink);
    return () => window.removeEventListener("hashchange", consumeLink);
  }, []);
  const session = useQuery({
    queryKey: ["staff-session"],
    queryFn: ({ signal }) => fetchSession(signal),
    enabled: accountLink === null,
    retry: false,
    refetchInterval: 60000,
  });
  const signIn = useMutation({
    mutationFn: (credentials: { email: string; password: string }) =>
      authenticate("sign-in/email", credentials),
    onSuccess: async () => {
      await client.cancelQueries();
      client.removeQueries({ queryKey: ["merchant"] });
      await client.invalidateQueries({ queryKey: ["staff-session"] });
    },
  });
  const signOut = useMutation({
    mutationFn: () => authenticate("sign-out", {}),
    onSuccess: async () => {
      await client.cancelQueries();
      client.removeQueries({ queryKey: ["merchant"] });
      client.setQueryData(["staff-session"], null);
      setSelectedId("");
      setCreating(false);
      setRegistering(false);
      signIn.reset();
    },
  });
  const merchantId =
    session.data?.merchants.find((merchant) => merchant.id === selectedId)?.id ??
    session.data?.merchants[0]?.id;
  const merchant = useQuery({
    queryKey: ["merchant", session.data?.user.id, merchantId],
    enabled: accountLink === null && !!session.data && !session.isError && !!merchantId,
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/merchants/${merchantId}`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
      if (!response.ok)
        throw new Error(
          "Merchant access is unavailable. Refresh your session or contact your operator.",
        );
      return merchantAccessSchema.parse(await response.json());
    },
    retry: false,
    refetchInterval: 60000,
  });

  function finishAccountLink() {
    // Verification changes identity state; reset may revoke the current session.
    // Discard cached merchant data and fetch the session again before showing it.
    void client.cancelQueries({ queryKey: ["staff-session"] });
    client.removeQueries({ queryKey: ["merchant"] });
    client.removeQueries({ queryKey: ["account-verification"] });
    client.setQueryData(["staff-session"], null);
    void client.invalidateQueries({ queryKey: ["staff-session"] });
    setAccountLink(null);
  }

  function finishRegistrationEntry() {
    setRegistering(false);
    if (new URLSearchParams(window.location.search).get("mode") === "register")
      window.history.replaceState(null, "", workspacePath);
  }

  if (accountLink?.kind === "invalid") return <InvalidAccountLink onDone={finishAccountLink} />;
  if (accountLink?.kind === "verify")
    return <VerifyEmail token={accountLink.token} onDone={finishAccountLink} />;
  if (accountLink?.kind === "reset")
    return <ResetPassword token={accountLink.token} onDone={finishAccountLink} />;

  if (session.isPending)
    return (
      <main className="auth-shell">
        <p role="status">Checking your session…</p>
      </main>
    );
  if (session.isError)
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <h1>Workspace unavailable</h1>
          <p role="alert">Unable to check your session.</p>
          <button
            onClick={() => void session.refetch()}
            disabled={session.isFetching}
            type="button"
          >
            {session.isFetching ? "Checking…" : "Try again"}
          </button>
        </div>
      </main>
    );
  if (!session.data && forgot) return <ForgotPassword onCancel={() => setForgot(false)} />;
  if (!session.data && registering) return <RegistrationEntry onCancel={finishRegistrationEntry} />;
  if (!session.data && accepting) return <AcceptInvitation onCancel={() => setAccepting(false)} />;
  if (session.data && accepting)
    return (
      <AcceptInvitation
        onCancel={() => {
          setAccepting(false);
          void session.refetch();
        }}
      />
    );
  if (!session.data)
    return (
      <main className="auth-shell">
        <form
          className="auth-card"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const parsed = signInFormSchema.safeParse({
              email: data.get("email") ?? "",
              password: data.get("password") ?? "",
            });
            if (!parsed.success) {
              setSignInErrors(extractFieldErrors(parsed));
              return;
            }
            setSignInErrors({});
            signIn.mutate(parsed.data);
          }}
        >
          <a className="brand" href="/">
            Fcom
          </a>
          <h1>Sign in to your workspace</h1>
          <p>Use your account, create one, or accept a team invitation.</p>
          <label htmlFor="email">Email</label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            maxLength={254}
            aria-invalid={Boolean(signInErrors.email)}
            aria-describedby={signInErrors.email ? "email-error" : undefined}
            className={signInErrors.email ? "input-error" : undefined}
            onChange={() =>
              signInErrors.email && setSignInErrors((e) => ({ ...e, email: undefined }))
            }
          />
          {signInErrors.email ? (
            <p id="email-error" role="alert" className="field-error">
              {signInErrors.email}
            </p>
          ) : null}
          <label htmlFor="password">Password</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            maxLength={128}
            aria-invalid={Boolean(signInErrors.password)}
            aria-describedby={signInErrors.password ? "password-error" : undefined}
            className={signInErrors.password ? "input-error" : undefined}
            onChange={() =>
              signInErrors.password && setSignInErrors((e) => ({ ...e, password: undefined }))
            }
          />
          {signInErrors.password ? (
            <p id="password-error" role="alert" className="field-error">
              {signInErrors.password}
            </p>
          ) : null}
          {signIn.isError ? <p role="alert">{signIn.error.message}</p> : null}
          <button type="submit" disabled={signIn.isPending}>
            {signIn.isPending ? "Signing in…" : "Sign in"}
          </button>
          <p className="auth-help">
            The reset link expires in one hour. If email delivery is not configured, ask your
            operator.
          </p>
          <button className="auth-quiet" type="button" onClick={() => setForgot(true)}>
            Forgot password?
          </button>
          <button type="button" onClick={() => setAccepting(true)}>
            Have an invitation token?
          </button>
          <RegistrationButton onClick={() => setRegistering(true)} />
        </form>
      </main>
    );

  const ownerRequestedWorkspace =
    registering && session.data.merchants.some((m) => m.id === merchantId && m.role === "owner");
  if (session.data.user.emailVerified && (!merchantId || creating || ownerRequestedWorkspace))
    return (
      <>
        <div className="staff-bar">
          <span>Signed in as {session.data.user.name}</span>
          <button type="button" onClick={() => setAccepting(true)}>
            Accept team invitation
          </button>
          <button type="button" disabled={signOut.isPending} onClick={() => signOut.mutate()}>
            {signOut.isPending ? "Signing out…" : "Sign out"}
          </button>
          {signOut.isError ? <p role="alert">{signOut.error.message}</p> : null}
        </div>
        <CreateWorkspace
          key={session.data.user.id}
          onCancel={
            merchantId
              ? () => {
                  finishRegistrationEntry();
                  setCreating(false);
                }
              : undefined
          }
          onCreated={async (id) => {
            setSelectedId(id);
            await client.invalidateQueries({ queryKey: ["staff-session"] });
            finishRegistrationEntry();
            setCreating(false);
          }}
        />
      </>
    );

  if (!merchantId)
    return (
      <>
        <div className="staff-bar">
          <span>Signed in as {session.data.user.name}</span>
          <button type="button" onClick={() => setAccepting(true)}>
            Accept team invitation
          </button>
          {session.data.user.emailVerified ? null : <VerificationRequest />}
          <button type="button" disabled={signOut.isPending} onClick={() => signOut.mutate()}>
            {signOut.isPending ? "Signing out…" : "Sign out"}
          </button>
          {signOut.isError ? <p role="alert">{signOut.error.message}</p> : null}
        </div>
        <main className="auth-shell">
          <div className="auth-card">
            <h1>Verify your email to get started</h1>
            <p>
              Use the verification link above, then refresh your session to create a workspace. You
              can also accept a team invitation.
            </p>
            <button type="button" onClick={() => setAccepting(true)}>
              Accept team invitation
            </button>
            <button
              type="button"
              onClick={() => void session.refetch()}
              disabled={session.isFetching}
            >
              Refresh session
            </button>
          </div>
        </main>
      </>
    );

  if (merchant.isError)
    return (
      <>
        <div className="staff-bar">
          <span>Signed in as {session.data.user.name}</span>
          <button type="button" disabled={signOut.isPending} onClick={() => signOut.mutate()}>
            {signOut.isPending ? "Signing out…" : "Sign out"}
          </button>
          {signOut.isError ? <p role="alert">{signOut.error.message}</p> : null}
        </div>
        <main className="auth-shell">
          <div className="auth-card">
            <h1>Merchant unavailable</h1>
            <p role="alert">{merchant.error.message}</p>
            <button
              type="button"
              disabled={session.isFetching || merchant.isFetching}
              onClick={() => {
                void session.refetch();
                void merchant.refetch();
              }}
            >
              Refresh session
            </button>
          </div>
        </main>
      </>
    );

  if (merchant.isPending)
    return (
      <main className="auth-shell">
        <p role="status">Loading your merchant…</p>
      </main>
    );

  return (
    <App
      initialView={initialWorkspaceView(window.location.search)}
      merchant={merchant.data}
      session={session.data}
      onSelectMerchant={(id) => setSelectedId(id)}
      onAcceptInvite={() => setAccepting(true)}
      onCreateWorkspace={() => setCreating(true)}
      onSignOut={() => signOut.mutate()}
      signOutPending={signOut.isPending}
      signOutError={signOut.isError ? signOut.error.message : null}
    />
  );
}
