import { merchantCreationResultSchema, registrationStatusSchema } from "@fcom/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  createWorkspaceFormSchema,
  extractFieldErrors,
  registerFormSchema,
} from "./form-schemas.ts";

function useRegistrationStatus() {
  return useQuery({
    queryKey: ["registration-status"],
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/auth/registration", {
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
      if (!response.ok) throw new Error("Registration status unavailable");
      return registrationStatusSchema.parse(await response.json());
    },
    retry: false,
    // Recheck on entry or explicit retry, so a background failure cannot clear a signup draft.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export function RegistrationButton({ onClick }: { onClick: () => void }) {
  const status = useRegistrationStatus();
  if (status.isPending) return <p role="status">Checking account creation…</p>;
  if (status.isError)
    return (
      <>
        <p role="alert">Account creation is temporarily unavailable.</p>
        <button type="button" onClick={() => void status.refetch()} disabled={status.isFetching}>
          {status.isFetching ? "Checking…" : "Check account creation again"}
        </button>
      </>
    );
  return status.data.available ? (
    <button type="button" onClick={onClick}>
      Create an account
    </button>
  ) : null;
}

export function RegistrationEntry({ onCancel }: { onCancel: () => void }) {
  const status = useRegistrationStatus();
  if (status.data?.available && !status.isError && !status.isFetching)
    return <RegisterAccount onCancel={onCancel} />;

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <h1>Create your account</h1>
        {status.isPending || status.isFetching ? (
          <p role="status">Checking account creation…</p>
        ) : status.isError ? (
          <>
            <p role="alert">Account creation is temporarily unavailable.</p>
            <button
              type="button"
              onClick={() => void status.refetch()}
              disabled={status.isFetching}
            >
              {status.isFetching ? "Checking…" : "Try again"}
            </button>
          </>
        ) : (
          <p>Account creation is unavailable. Ask your operator for help getting started.</p>
        )}
        <button type="button" className="auth-quiet" onClick={onCancel}>
          Back to sign in
        </button>
      </div>
    </main>
  );
}

export function RegisterAccount({ onCancel }: { onCancel: () => void }) {
  const [fieldErrors, setFieldErrors] = useState<{
    name?: string;
    email?: string;
    password?: string;
  }>({});
  const register = useMutation({
    mutationFn: async (body: { name: string; email: string; password: string }) => {
      let response: Response;
      try {
        response = await fetch("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        throw new Error(
          "Registration couldn’t be confirmed. Try again, or sign in if your account was already created.",
        );
      }
      if (response.status === 429)
        throw new Error("Too many attempts. Wait a minute and try again.");
      if (!response.ok) throw new Error("Registration is unavailable. Try again later.");
    },
  });
  return (
    <main className="auth-shell">
      <form
        className="auth-card"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const raw = {
            name: data.get("name") ?? "",
            email: data.get("email") ?? "",
            password: data.get("password") ?? "",
          };
          const parsed = registerFormSchema.safeParse(raw);
          if (!parsed.success) {
            setFieldErrors(extractFieldErrors(parsed));
            return;
          }
          setFieldErrors({});
          register.mutate(parsed.data);
        }}
      >
        <h1>Create your account</h1>
        {register.isSuccess ? (
          <p role="status">
            If this address is new, a verification link has been sent. Verify your email, then sign
            in to create your workspace. Existing accounts can sign in and request a verification
            link.
          </p>
        ) : (
          <>
            <label htmlFor="signup-name">Your name</label>
            <input
              id="signup-name"
              name="name"
              autoComplete="name"
              maxLength={100}
              disabled={register.isPending}
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={fieldErrors.name ? "signup-name-error" : undefined}
              className={fieldErrors.name ? "input-error" : undefined}
              onChange={() =>
                fieldErrors.name && setFieldErrors((f) => ({ ...f, name: undefined }))
              }
            />
            {fieldErrors.name ? (
              <p id="signup-name-error" role="alert" className="field-error">
                {fieldErrors.name}
              </p>
            ) : null}
            <label htmlFor="signup-email">Email</label>
            <input
              id="signup-email"
              name="email"
              type="email"
              autoComplete="username"
              maxLength={254}
              disabled={register.isPending}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? "signup-email-error" : undefined}
              className={fieldErrors.email ? "input-error" : undefined}
              onChange={() =>
                fieldErrors.email && setFieldErrors((f) => ({ ...f, email: undefined }))
              }
            />
            {fieldErrors.email ? (
              <p id="signup-email-error" role="alert" className="field-error">
                {fieldErrors.email}
              </p>
            ) : null}
            <label htmlFor="signup-password">Password</label>
            <input
              id="signup-password"
              name="password"
              type="password"
              autoComplete="new-password"
              maxLength={128}
              disabled={register.isPending}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? "signup-password-error" : undefined}
              className={fieldErrors.password ? "input-error" : undefined}
              onChange={() =>
                fieldErrors.password && setFieldErrors((f) => ({ ...f, password: undefined }))
              }
            />
            {fieldErrors.password ? (
              <p id="signup-password-error" role="alert" className="field-error">
                {fieldErrors.password}
              </p>
            ) : null}
            <p>
              Use 12 to 128 characters. Your email must be verified before you can create a
              workspace.
            </p>
            {register.isError ? <p role="alert">{register.error.message}</p> : null}
            <button type="submit" disabled={register.isPending}>
              {register.isPending ? "Creating…" : "Create account"}
            </button>
          </>
        )}
        <button
          type="button"
          className="auth-quiet"
          onClick={onCancel}
          disabled={register.isPending}
        >
          Back to sign in
        </button>
      </form>
    </main>
  );
}

export function CreateWorkspace({
  onCreated,
  onCancel,
}: {
  onCreated: (id: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [attempt, setAttempt] = useState<{ actionId: string; name: string } | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: async (body: { actionId: string; name: string }) => {
      let response: Response;
      try {
        response = await fetch("/api/merchants", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        throw new Error("Creation couldn’t be confirmed. Retry to recover the same workspace.");
      }
      if (response.status === 429)
        throw new Error("Too many workspaces created. Wait a minute and retry.");
      if (response.status === 403)
        throw new Error("Verify your email and refresh your session before retrying.");
      if (!response.ok) throw new Error("Creation couldn’t be confirmed. Retry the same request.");
      return merchantCreationResultSchema.parse(await response.json());
    },
    onSuccess: (result) => onCreated(result.merchant.id),
  });
  return (
    <main className="auth-shell">
      <form
        className="auth-card"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const name = new FormData(event.currentTarget).get("name");
          const parsed = createWorkspaceFormSchema.safeParse({
            name: typeof name === "string" ? name : "",
          });
          if (!parsed.success) {
            setNameError(parsed.error.issues[0]?.message ?? "Business name is required");
            return;
          }
          setNameError(null);
          const request = attempt ?? { actionId: crypto.randomUUID(), name: parsed.data.name };
          setAttempt(request);
          create.mutate(request);
        }}
      >
        <h1>Create your workspace</h1>
        <p>
          You will be the owner. Your workspace starts without a connected Page or an AI credit
          allowance.
        </p>
        <label htmlFor="workspace-name">Business name</label>
        <input
          id="workspace-name"
          name="name"
          maxLength={100}
          readOnly={attempt !== null}
          aria-invalid={Boolean(nameError)}
          aria-describedby={nameError ? "workspace-name-error" : undefined}
          className={nameError ? "input-error" : undefined}
          onChange={() => nameError && setNameError(null)}
        />
        {nameError ? (
          <p id="workspace-name-error" role="alert" className="field-error">
            {nameError}
          </p>
        ) : null}
        {create.isError ? <p role="alert">{create.error.message}</p> : null}
        <button type="submit" disabled={create.isPending}>
          {create.isPending
            ? "Creating…"
            : attempt
              ? "Retry workspace creation"
              : "Create workspace"}
        </button>
        {onCancel && !attempt ? (
          <button type="button" className="auth-quiet" onClick={onCancel}>
            Back to workspace
          </button>
        ) : null}
      </form>
    </main>
  );
}
