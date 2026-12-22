import {
  invitationCreatedSchema,
  invitationPageSchema,
  type MerchantAccess,
} from "@fcom/contracts";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useRef, useState } from "react";
import { inviteEmailFormSchema } from "./form-schemas.ts";

function focusIssuedToken(field: HTMLInputElement | null) {
  field?.focus();
}

function focusConfirmation(button: HTMLButtonElement | null) {
  button?.focus();
}

export function Invitations({ merchant }: { merchant: MerchantAccess }) {
  const client = useQueryClient();
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const restoreFocusId = useRef<string | null>(null);
  const queryKey = ["merchant", merchant.id, "invitations"];
  const invitations = useInfiniteQuery({
    queryKey,
    initialPageParam: "",
    queryFn: async ({ signal, pageParam }) => {
      try {
        const response = await fetch(
          `/api/merchants/${merchant.id}/team/invitations${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
          { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) },
        );
        if (!response.ok) throw new Error("Invitations unavailable");
        return invitationPageSchema.parse(await response.json());
      } catch (cause) {
        if (signal.aborted) throw cause;
        throw new Error("Invitations couldn’t load. Try again or refresh your session.");
      }
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
    refetchInterval: 30000,
  });
  const create = useMutation({
    mutationFn: async (email: string) => {
      let response: Response;
      try {
        response = await fetch(`/api/merchants/${merchant.id}/team/invitations`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
          signal: AbortSignal.timeout(10000),
        });
      } catch {
        throw new Error("The invitation couldn’t be created. Try again.");
      }
      if (response.status === 409) {
        const body: unknown = await response.json().catch(() => null);
        const message =
          body && typeof body === "object" && "error" in body && typeof body.error === "string"
            ? body.error
            : "That invitation conflicts with current access.";
        throw new Error(message);
      }
      if (!response.ok)
        throw new Error("The invitation couldn’t be created. Refresh and try again.");
      return invitationCreatedSchema.parse(await response.json());
    },
    onSuccess: async (created) => {
      setIssuedToken(created.token);
      await client.invalidateQueries({ queryKey });
    },
  });
  const revoke = useMutation({
    mutationFn: async (invitationId: string) => {
      let response: Response;
      try {
        response = await fetch(
          `/api/merchants/${merchant.id}/team/invitations/${encodeURIComponent(invitationId)}`,
          { method: "DELETE", signal: AbortSignal.timeout(10000) },
        );
      } catch {
        throw new Error("The revocation couldn’t be confirmed. Retry to finish it.");
      }
      if (response.status === 409) throw new Error("That invitation was already accepted.");
      if (!response.ok)
        throw new Error("The invitation couldn’t be revoked. Refresh and try again.");
    },
    onSuccess: async () => {
      setConfirmId(null);
      await client.invalidateQueries({ queryKey });
    },
  });
  const items = [
    ...new Map(
      invitations.data?.pages
        .flatMap((page) => page.items)
        .map((item) => [item.invitationId, item]),
    ).values(),
  ];
  const readFailed = invitations.isError || invitations.isFetchNextPageError;
  return (
    <section className="team-invite" aria-labelledby="invitation-title">
      <h2 id="invitation-title">Invite staff</h2>
      <p>
        Email delivery is not configured. The token is shown once and must be shared through a
        private channel. It expires in 72 hours and does not prove the person controls the email.
      </p>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const email = new FormData(event.currentTarget).get("email");
          const parsed = inviteEmailFormSchema.safeParse({
            email: typeof email === "string" ? email : "",
          });
          if (!parsed.success) {
            setEmailError(parsed.error.issues[0]?.message ?? "Please enter a valid email address");
            return;
          }
          setEmailError(null);
          if (!issuedToken) create.mutate(parsed.data.email);
        }}
      >
        <label htmlFor="invite-email">Staff email</label>
        <input
          id="invite-email"
          name="email"
          type="email"
          autoComplete="off"
          maxLength={254}
          aria-invalid={Boolean(emailError)}
          aria-describedby={emailError ? "invite-email-error" : undefined}
          className={emailError ? "input-error" : undefined}
          onChange={() => emailError && setEmailError(null)}
        />
        {emailError ? (
          <p id="invite-email-error" role="alert" className="field-error">
            {emailError}
          </p>
        ) : null}
        <button type="submit" disabled={create.isPending || readFailed || issuedToken !== null}>
          {create.isPending ? "Creating invitation…" : "Create invitation"}
        </button>
      </form>
      {create.isError ? <p role="alert">{create.error.message}</p> : null}
      {issuedToken ? (
        <div className="team-feedback invitation-token-box">
          <p id="invitation-token-help">
            Copy this token before leaving the page. It cannot be shown again.
          </p>
          <div className="token-copy-row">
            <input
              className="team-token"
              ref={focusIssuedToken}
              readOnly
              aria-describedby="invitation-token-help"
              aria-label="Invitation token"
              value={issuedToken}
            />
            <button
              type="button"
              className="copy-button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(issuedToken);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                } catch {
                  // Fallback if clipboard API is restricted
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }
              }}
            >
              {copied ? (
                <>
                  <Check size={14} aria-hidden="true" />
                  <span>Copied!</span>
                </>
              ) : (
                <>
                  <Copy size={14} aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setIssuedToken(null);
              setCopied(false);
              create.reset();
            }}
          >
            I copied the token
          </button>
        </div>
      ) : null}
      {invitations.isPending ? <p role="status">Loading invitations…</p> : null}
      {readFailed ? (
        <div className="team-feedback">
          <p role="alert">{invitations.error?.message ?? "The next invitations couldn’t load."}</p>
          <button
            type="button"
            disabled={invitations.isFetching}
            onClick={() =>
              void (invitations.isFetchNextPageError
                ? invitations.fetchNextPage()
                : invitations.refetch())
            }
          >
            {invitations.isFetching ? "Refreshing…" : "Try again"}
          </button>
        </div>
      ) : null}
      {revoke.isError ? <p role="alert">{revoke.error.message}</p> : null}
      {items.length > 0 ? (
        <ul className="team-list">
          {items.map((item) => (
            <li key={item.invitationId} className="team-member">
              <div className="team-person">
                <strong>{item.email}</strong>
                <span>Expires {new Date(item.expiresAt).toLocaleString()}</span>
              </div>
              {confirmId === item.invitationId ? (
                <div className="team-confirm">
                  <p id={`revoke-${item.invitationId}`}>
                    Revoke the invitation for {item.email}? The token will stop working.
                  </p>
                  <div className="team-actions">
                    <button
                      className="team-remove"
                      ref={focusConfirmation}
                      type="button"
                      aria-describedby={`revoke-${item.invitationId}`}
                      disabled={revoke.isPending || readFailed}
                      onClick={() => revoke.mutate(item.invitationId)}
                    >
                      {revoke.isPending ? "Revoking…" : "Confirm revocation"}
                    </button>
                    <button
                      type="button"
                      disabled={revoke.isPending}
                      onClick={() => {
                        restoreFocusId.current = item.invitationId;
                        setConfirmId(null);
                        revoke.reset();
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={revoke.isPending || readFailed}
                  aria-label={`Revoke invitation for ${item.email}`}
                  ref={(button) => {
                    if (button && restoreFocusId.current === item.invitationId) {
                      button.focus();
                      restoreFocusId.current = null;
                    }
                  }}
                  onClick={() => {
                    revoke.reset();
                    setConfirmId(item.invitationId);
                  }}
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {invitations.hasNextPage ? (
        <button
          type="button"
          disabled={invitations.isFetching || revoke.isPending || readFailed}
          onClick={() => void invitations.fetchNextPage()}
        >
          {invitations.isFetchingNextPage ? "Loading more…" : "Load more invitations"}
        </button>
      ) : null}
    </section>
  );
}
