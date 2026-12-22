import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { acceptInvitationFormSchema, extractFieldErrors } from "./form-schemas.ts";

async function acceptInvitation(body: { token: string; name: string; password: string }) {
  let response: Response;
  try {
    response = await fetch("/api/team/invitations/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new Error("The invitation couldn’t be checked. Try again.");
  }
  if (response.status === 429) throw new Error("Too many attempts. Wait a minute and try again.");
  if (response.status === 401) throw new Error("That password doesn’t match the existing account.");
  if (response.status === 503) throw new Error("The invitation couldn’t be checked. Try again.");
  if (!response.ok) throw new Error("This invitation is unavailable. Ask the owner for a new one.");
}

export function AcceptInvitation({ onCancel }: { onCancel: () => void }) {
  const [done, setDone] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    token?: string;
    name?: string;
    password?: string;
  }>({});
  const accept = useMutation({
    mutationFn: acceptInvitation,
    onSuccess: () => setDone(true),
  });
  return (
    <main className="auth-shell">
      <form
        className="auth-card"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const parsed = acceptInvitationFormSchema.safeParse({
            token: data.get("token") ?? "",
            name: data.get("name") ?? "",
            password: data.get("password") ?? "",
          });
          if (!parsed.success) {
            setFieldErrors(extractFieldErrors(parsed));
            return;
          }
          setFieldErrors({});
          accept.mutate(parsed.data);
        }}
      >
        <a className="brand" href="/">
          Fcom
        </a>
        <h1>Accept a staff invitation</h1>
        <p>
          Paste the token from the merchant owner. This does not verify control of the email
          address. If you already have an account, enter its current password.
        </p>
        {done ? (
          <p role="status">Account ready. Sign in with the invited email and your password.</p>
        ) : (
          <>
            <label htmlFor="invitation-token">Invitation token</label>
            <input
              id="invitation-token"
              name="token"
              type="text"
              autoComplete="off"
              maxLength={43}
              spellCheck={false}
              aria-invalid={Boolean(fieldErrors.token)}
              aria-describedby={fieldErrors.token ? "invitation-token-error" : undefined}
              className={fieldErrors.token ? "input-error" : undefined}
              onChange={() =>
                fieldErrors.token && setFieldErrors((f) => ({ ...f, token: undefined }))
              }
            />
            {fieldErrors.token ? (
              <p id="invitation-token-error" role="alert" className="field-error">
                {fieldErrors.token}
              </p>
            ) : null}
            <label htmlFor="invitation-name">Your name</label>
            <input
              id="invitation-name"
              name="name"
              type="text"
              autoComplete="name"
              maxLength={100}
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={fieldErrors.name ? "invitation-name-error" : undefined}
              className={fieldErrors.name ? "input-error" : undefined}
              onChange={() =>
                fieldErrors.name && setFieldErrors((f) => ({ ...f, name: undefined }))
              }
            />
            {fieldErrors.name ? (
              <p id="invitation-name-error" role="alert" className="field-error">
                {fieldErrors.name}
              </p>
            ) : null}
            <label htmlFor="invitation-password">Password</label>
            <input
              id="invitation-password"
              name="password"
              type="password"
              autoComplete="new-password"
              maxLength={128}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? "invitation-password-error" : undefined}
              className={fieldErrors.password ? "input-error" : undefined}
              onChange={() =>
                fieldErrors.password && setFieldErrors((f) => ({ ...f, password: undefined }))
              }
            />
            {fieldErrors.password ? (
              <p id="invitation-password-error" role="alert" className="field-error">
                {fieldErrors.password}
              </p>
            ) : null}
            {accept.isError ? <p role="alert">{accept.error.message}</p> : null}
            <button type="submit" disabled={accept.isPending}>
              {accept.isPending ? "Checking invitation…" : "Create staff access"}
            </button>
          </>
        )}
        <button type="button" onClick={onCancel}>
          Back to sign in
        </button>
      </form>
    </main>
  );
}
