import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { forgotPasswordFormSchema, resetPasswordFormSchema } from "./form-schemas.ts";

async function postAuth(path: string, body?: unknown) {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error("The request couldn’t be completed. Try again.");
  }
  if (response.status === 429) throw new Error("Too many attempts. Wait a minute and try again.");
  if (response.status === 503) {
    const payload: unknown = await response.json().catch(() => null);
    if (
      payload &&
      typeof payload === "object" &&
      "error" in payload &&
      payload.error === "Email delivery is not configured"
    )
      throw new Error("Email delivery is not configured. Ask your operator for help.");
    throw new Error("The request couldn’t be completed. Try again.");
  }
  if (!response.ok) throw new Error("That link is invalid or expired. Request a new one.");
}

type AccountLink = { kind: "reset" | "verify"; token: string } | { kind: "invalid" };

export function readAccountHash(hash: string): AccountLink | null {
  const kind = hash.startsWith("#reset=") ? "reset" : hash.startsWith("#verify=") ? "verify" : null;
  if (!kind) return null;
  try {
    const token = decodeURIComponent(hash.slice(`#${kind}=`.length));
    const minimum = kind === "reset" ? 16 : 20;
    const maximum = kind === "reset" ? 200 : 4000;
    if (token.length < minimum || token.length > maximum) return { kind: "invalid" };
    return { kind, token };
  } catch {
    return { kind: "invalid" };
  }
}

export function InvalidAccountLink({ onDone }: { onDone: () => void }) {
  return (
    <main className="auth-shell">
      <div className="auth-card">
        <h1>Account link unavailable</h1>
        <p role="alert">
          This link is invalid or incomplete. Request a new reset or verification link.
        </p>
        <button type="button" onClick={onDone}>
          Continue to workspace
        </button>
      </div>
    </main>
  );
}

export function ForgotPassword({ onCancel }: { onCancel: () => void }) {
  const [sent, setSent] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const request = useMutation({
    mutationFn: (email: string) => postAuth("/api/auth/request-password-reset", { email }),
    onSuccess: () => setSent(true),
  });
  return (
    <main className="auth-shell">
      <form
        className="auth-card"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const email = new FormData(event.currentTarget).get("email");
          const parsed = forgotPasswordFormSchema.safeParse({
            email: typeof email === "string" ? email : "",
          });
          if (!parsed.success) {
            setEmailError(parsed.error.issues[0]?.message ?? "Please enter a valid email address");
            return;
          }
          setEmailError(null);
          request.mutate(parsed.data.email);
        }}
      >
        <h1>Reset your password</h1>
        <p>If an account exists for that email, a link will be sent. It expires in one hour.</p>
        {sent ? (
          <p role="status">Check the email inbox for that address.</p>
        ) : (
          <>
            <label htmlFor="reset-email">Email</label>
            <input
              id="reset-email"
              name="email"
              type="email"
              autoComplete="username"
              maxLength={254}
              aria-invalid={Boolean(emailError)}
              aria-describedby={emailError ? "reset-email-error" : undefined}
              className={emailError ? "input-error" : undefined}
              onChange={() => emailError && setEmailError(null)}
            />
            {emailError ? (
              <p id="reset-email-error" role="alert" className="field-error">
                {emailError}
              </p>
            ) : null}
            {request.isError ? <p role="alert">{request.error.message}</p> : null}
            <button type="submit" disabled={request.isPending}>
              {request.isPending ? "Sending…" : "Send reset link"}
            </button>
          </>
        )}
        <button className="auth-quiet" type="button" onClick={onCancel}>
          Back to sign in
        </button>
      </form>
    </main>
  );
}

export function ResetPassword({ token, onDone }: { token: string; onDone: () => void }) {
  const [done, setDone] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const reset = useMutation({
    mutationFn: (newPassword: string) =>
      postAuth("/api/auth/reset-password", { token, newPassword }),
    onSuccess: () => setDone(true),
  });
  return (
    <main className="auth-shell">
      <form
        className="auth-card"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const password = new FormData(event.currentTarget).get("password");
          const parsed = resetPasswordFormSchema.safeParse({
            password: typeof password === "string" ? password : "",
          });
          if (!parsed.success) {
            setPasswordError(
              parsed.error.issues[0]?.message ?? "Password must be at least 12 characters",
            );
            return;
          }
          setPasswordError(null);
          reset.mutate(parsed.data.password);
        }}
      >
        <h1>Choose a new password</h1>
        <p>Use 12 to 128 characters. This replaces the password for your account.</p>
        {done ? (
          <p role="status">Password updated. Sign in with the new password.</p>
        ) : (
          <>
            <label htmlFor="new-password">New password</label>
            <input
              id="new-password"
              name="password"
              type="password"
              autoComplete="new-password"
              maxLength={128}
              aria-invalid={Boolean(passwordError)}
              aria-describedby={passwordError ? "new-password-error" : undefined}
              className={passwordError ? "input-error" : undefined}
              onChange={() => passwordError && setPasswordError(null)}
            />
            {passwordError ? (
              <p id="new-password-error" role="alert" className="field-error">
                {passwordError}
              </p>
            ) : null}
            {reset.isError ? <p role="alert">{reset.error.message}</p> : null}
            <button type="submit" disabled={reset.isPending}>
              {reset.isPending ? "Updating…" : "Update password"}
            </button>
          </>
        )}
        <button className="auth-quiet" type="button" onClick={onDone}>
          Continue to workspace
        </button>
      </form>
    </main>
  );
}

export function VerificationRequest() {
  const [note, setNote] = useState("");
  const send = useMutation({
    mutationFn: () => postAuth("/api/auth/send-verification-email", {}),
    onSuccess: () => setNote("Verification link sent. It expires in one hour."),
  });
  return (
    <>
      <button type="button" disabled={send.isPending} onClick={() => send.mutate()}>
        {send.isPending ? "Sending…" : "Send verification link"}
      </button>
      {send.isError ? <span role="alert">{send.error.message}</span> : null}
      {note && !send.isError && !send.isPending ? <span role="status">{note}</span> : null}
    </>
  );
}

export function VerifyEmail({ token, onDone }: { token: string; onDone: () => void }) {
  const verification = useQuery({
    queryKey: ["account-verification", token],
    queryFn: async () => {
      await postAuth("/api/auth/verify-email", { token });
      return true;
    },
    // Do not submit another verification on focus, reconnect or a remount.
    // Only an explicit retry repeats a failed request; the exit clears this cache.
    staleTime: Infinity,
    retry: false,
    retryOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const checking = verification.isPending || verification.isFetching;
  return (
    <main className="auth-shell">
      <div className="auth-card">
        <h1>Email verification</h1>
        {checking ? <p role="status">Checking the verification link…</p> : null}
        {!checking && verification.isSuccess ? <p role="status">Email verified.</p> : null}
        {!checking && verification.isError ? (
          <>
            <p role="alert">{verification.error.message}</p>
            <button type="button" onClick={() => void verification.refetch()}>
              Try again
            </button>
          </>
        ) : null}
        <button type="button" disabled={checking} onClick={onDone}>
          Continue to workspace
        </button>
      </div>
    </main>
  );
}
