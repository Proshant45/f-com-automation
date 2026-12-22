import { conversationControlSchema, replyResultSchema, staffReplySchema } from "@fcom/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Clock3, Pause, Send, Sparkles, UserRound } from "lucide-react";
import { useRef, useState } from "react";
import { BANGLADESH_QUICK_REPLIES } from "./inbox-presentation.ts";

type Revision = { contextRevision: number; controlRevision: number };
export type ReplyDraft = {
  text: string;
  revision: Revision | null;
  attempt: ReturnType<typeof staffReplySchema.parse> | null;
};
export const emptyReplyDraft: ReplyDraft = { text: "", revision: null, attempt: null };
class ConversationRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
async function request(path: string, body?: unknown, outerSignal?: AbortSignal) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: outerSignal
      ? AbortSignal.any([outerSignal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  });
  const data: unknown = await response.json();
  if (!response.ok)
    throw new ConversationRequestError(
      typeof data === "object" && data !== null && "error" in data && typeof data.error === "string"
        ? data.error
        : "Conversation unavailable. Refresh and try again.",
      response.status,
    );
  return data;
}
function windowLabel(endsAt: string) {
  const minutes = Math.max(1, Math.ceil((Date.parse(endsAt) - Date.now()) / 60000));
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}h ${minutes % 60}m to reply`
    : `${minutes}m to reply`;
}
export function ConversationControls({
  merchantId,
  conversationId,
  reviewedRevision,
  reviewMessages,
  historyAvailable,
  draft,
  onDraftChange,
  onSent,
}: {
  merchantId: string;
  conversationId: string;
  reviewedRevision: number;
  reviewMessages: () => Promise<number>;
  historyAvailable: boolean;
  draft: ReplyDraft;
  onDraftChange: (update: (draft: ReplyDraft) => ReplyDraft) => void;
  onSent: () => void;
}) {
  const client = useQueryClient();
  const key = ["merchant", merchantId, "conversation", conversationId, "control"];
  const url = `/api/merchants/${merchantId}/conversations/${conversationId}`;
  const submitting = useRef(false);
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const control = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) =>
      conversationControlSchema.parse(await request(`${url}/control`, undefined, signal)),
    retry: false,
    refetchInterval: 3000,
  });
  const refresh = async () => {
    await Promise.allSettled([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: ["merchant", merchantId, "conversations"] }),
      client.invalidateQueries({
        queryKey: ["merchant", merchantId, "conversation", conversationId, "summary"],
      }),
      client.invalidateQueries({
        queryKey: ["merchant", merchantId, "conversation", conversationId, "timeline"],
      }),
    ]);
  };
  const change = useMutation({
    mutationFn: async (operation: "takeover" | "handback") => {
      if (!control.data) throw new Error("Load the conversation first.");
      return conversationControlSchema.parse(
        await request(`${url}/control`, {
          operation,
          controlRevision: control.data.controlRevision,
        }),
      );
    },
    onSuccess: (data) => {
      client.setQueryData(key, data);
      send.reset();
    },
    onSettled: refresh,
  });
  const send = useMutation({
    mutationFn: async (payload: ReturnType<typeof staffReplySchema.parse>) => {
      const result = replyResultSchema.parse(await request(`${url}/replies`, payload));
      if (result.actionId !== payload.actionId)
        throw new Error("Send status unavailable. Check this same send again.");
      return result;
    },
    onSuccess: (result, payload) => {
      onDraftChange((current) =>
        current.attempt?.actionId !== payload.actionId
          ? current
          : result.status === "accepted"
            ? emptyReplyDraft
            : { ...current, attempt: null },
      );
      if (result.status === "accepted") onSent();
    },
    onError: (error, payload) => {
      if (error instanceof ConversationRequestError && error.status >= 400 && error.status < 500)
        onDraftChange((current) =>
          current.attempt?.actionId === payload.actionId ? { ...current, attempt: null } : current,
        );
    },
    onSettled: async () => {
      submitting.current = false;
      await refresh();
    },
  });
  const sendStatus = send.isSuccess
    ? send.data.status === "accepted"
      ? "Reply accepted by Messenger."
      : send.data.status === "uncertain"
        ? "The send outcome is unknown. Check Messenger before sending again."
        : "This reply wasn’t sent. Review the Page connection before trying again."
    : null;
  if (control.isPending)
    return (
      <section className="reply-composer">
        <p role="status">Loading reply controls…</p>
      </section>
    );
  if (control.isError)
    return (
      <section className="reply-composer">
        <div className="inline-notice danger" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>Reply controls couldn’t load. Your draft is kept and sending is paused.</span>
          <button
            type="button"
            className="text-button"
            disabled={control.isFetching}
            onClick={() => void control.refetch()}
          >
            Retry controls
          </button>
        </div>
      </section>
    );
  const state = control.data;
  const busy = change.isPending || send.isPending || reviewing;
  const uncertain = state.actions.some(
    (action) => action.status === "sending" || action.status === "uncertain",
  );
  const owned = state.isAssignee && state.mode === "human";
  const canSend =
    historyAvailable && owned && state.sendingAvailable && state.windowOpen && !uncertain;
  const needsReview =
    reviewedRevision !== state.contextRevision ||
    (!!draft.revision &&
      (draft.revision.contextRevision !== state.contextRevision ||
        draft.revision.controlRevision !== state.controlRevision));
  const submit = () => {
    if (
      !canSend ||
      busy ||
      submitting.current ||
      !draft.text.trim() ||
      (needsReview && !draft.attempt)
    )
      return;
    try {
      const payload =
        draft.attempt ??
        staffReplySchema.parse({
          actionId: crypto.randomUUID(),
          text: draft.text,
          contextRevision: draft.revision?.contextRevision ?? reviewedRevision,
          controlRevision: draft.revision?.controlRevision ?? state.controlRevision,
        });
      submitting.current = true;
      onDraftChange((current) => ({ ...current, attempt: payload }));
      send.mutate(payload);
    } catch {
      setReviewError("Review the conversation and enter a reply of up to 1,500 characters.");
    }
  };
  return (
    <section className="reply-composer" aria-label="Reply controls">
      <div className="composer-control-row">
        <span className="ownership-label">
          <UserRound size={15} aria-hidden="true" />
          {owned
            ? "Assigned to you"
            : state.assigneeName
              ? `Assigned to ${state.assigneeName}`
              : state.mode === "ai"
                ? state.automationReleased
                  ? "AI handling"
                  : "Unassigned · Auto reply off"
                : "Unassigned"}
        </span>
        <div className="composer-actions">
          {owned ? (
            <button
              className="text-button"
              type="button"
              disabled={busy || uncertain}
              onClick={() => change.mutate("handback")}
            >
              {state.automationReleased ? "Hand back to AI" : "Return to queue"}
            </button>
          ) : (
            <button
              className="takeover-button"
              type="button"
              disabled={busy || !state.canTakeOver}
              onClick={() => change.mutate("takeover")}
            >
              {change.isPending ? "Taking over…" : "Take over"}
            </button>
          )}
          <span
            className={`window-label ${state.windowOpen ? "" : "closed"}`}
            title={new Date(state.replyWindowEndsAt).toLocaleString()}
          >
            <Clock3 size={13} aria-hidden="true" />
            {state.windowOpen ? windowLabel(state.replyWindowEndsAt) : "Reply window closed"}
          </span>
        </div>
      </div>
      {uncertain ? (
        <div className="inline-notice warning" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>
            A reply’s send status needs checking. Check Messenger and ask the operator to reconcile
            it before replying again.
          </span>
        </div>
      ) : null}
      {!state.windowOpen ? (
        <p className="composer-notice">
          Replies are available for 24 hours after the customer’s latest message. Your draft is
          kept.
        </p>
      ) : null}
      {!state.sendingAvailable ? (
        <p className="composer-notice danger-text" role="alert">
          Messenger sending is unavailable. Ask the operator to check this Page.
        </p>
      ) : null}
      {change.isError ? (
        <p className="composer-notice danger-text" role="alert">
          {change.error.message}
        </p>
      ) : null}
      {!historyAvailable ? (
        <p className="composer-notice">
          Latest history is unavailable. Sending is paused while you refresh it.
        </p>
      ) : null}
      {historyAvailable && needsReview && !draft.attempt ? (
        <div className="inline-notice warning" role="alert">
          <span>
            New messages or ownership changes arrived. Review them before sending your draft.
          </span>
          <button
            className="text-button"
            type="button"
            disabled={busy}
            onClick={async () => {
              setReviewing(true);
              setReviewError("");
              try {
                const revision = await reviewMessages();
                const result = await control.refetch();
                if (result.isError || !result.data) throw new Error("Control refresh failed");
                const controlRevision = result.data.controlRevision;
                onDraftChange((current) => ({
                  ...current,
                  revision: { contextRevision: revision, controlRevision },
                }));
              } catch {
                setReviewError("The conversation couldn’t refresh. Try again before sending.");
              } finally {
                setReviewing(false);
              }
            }}
          >
            {reviewing ? "Refreshing…" : "Review latest messages"}
          </button>
        </div>
      ) : null}
      {canSend && !draft.attempt ? (
        <div className="quick-reply-row">
          <span className="quick-reply-label">
            <Sparkles size={12} aria-hidden="true" />
            <span>Quick:</span>
          </span>
          <div className="quick-reply-chips">
            {BANGLADESH_QUICK_REPLIES.map((snippet) => (
              <button
                key={snippet}
                type="button"
                className="quick-chip"
                onClick={() => {
                  onDraftChange((current) => ({
                    ...current,
                    text: current.text.trim() ? `${current.text.trim()} ${snippet}` : snippet,
                    revision: current.revision ?? {
                      contextRevision: reviewedRevision,
                      controlRevision: state.controlRevision,
                    },
                  }));
                }}
              >
                {snippet}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <form
        className="reply-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label className="sr-only" htmlFor={`reply-${conversationId}`}>
          Reply to customer
        </label>
        <textarea
          id={`reply-${conversationId}`}
          rows={3}
          maxLength={1500}
          value={draft.text}
          disabled={!canSend || busy || !!draft.attempt}
          placeholder={owned ? "Write a reply…" : "Take over this conversation to reply…"}
          aria-describedby={`reply-help-${conversationId}`}
          dir="auto"
          onChange={(event) => {
            const text = event.target.value;
            onDraftChange((current) => ({
              ...current,
              text,
              revision: !text
                ? null
                : (current.revision ?? {
                    contextRevision: reviewedRevision,
                    controlRevision: state.controlRevision,
                  }),
            }));
            send.reset();
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey) &&
              !event.nativeEvent.isComposing &&
              !event.repeat
            ) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="composer-footer">
          <span id={`reply-help-${conversationId}`}>
            {owned ? "Ctrl / ⌘ + Enter to send" : "Take over to reply as staff"}
            {draft.text.length > 0 ? (
              <span className="character-count"> · {draft.text.length}/1,500</span>
            ) : null}
          </span>
          <button
            className="send-button"
            type="submit"
            disabled={!canSend || busy || !draft.text.trim() || (needsReview && !draft.attempt)}
          >
            {send.isPending ? "Sending…" : draft.attempt ? "Check send status" : "Send reply"}
            <Send size={15} aria-hidden="true" />
          </button>
        </div>
      </form>
      {send.isError ? (
        <p className="composer-notice danger-text" role="alert">
          {send.error.message}
          {draft.attempt
            ? " Checking again uses this same action and won’t resend a recorded reply."
            : ""}
        </p>
      ) : null}
      {reviewError ? (
        <p className="composer-notice danger-text" role="alert">
          {reviewError}
        </p>
      ) : null}
      {sendStatus ? (
        <p
          className={`composer-notice ${send.data?.status === "uncertain" ? "danger-text" : ""}`}
          role="status"
        >
          {sendStatus}
        </p>
      ) : null}
      {!state.automationReleased ? (
        <span className="composer-ai-note">
          <Pause size={11} aria-hidden="true" />
          Automatic replies are paused
        </span>
      ) : null}
    </section>
  );
}
