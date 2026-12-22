import { conversationSchema, timelinePageSchema } from "@fcom/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowLeft, MessageCircle, RefreshCw, UserRound } from "lucide-react";
import { useState } from "react";
import { ConversationControls, type ReplyDraft } from "./ConversationControls.tsx";
import { ConversationTimeline } from "./ConversationTimeline.tsx";
import { chronologicalTimeline, customerLabel } from "./inbox-presentation.ts";
import { readInbox } from "./inbox-request.ts";

export function ConversationPane({
  merchantId,
  conversationId,
  draft,
  onDraftChange,
  onBack,
}: {
  merchantId: string;
  conversationId: string;
  draft: ReplyDraft;
  onDraftChange: (update: (current: ReplyDraft) => ReplyDraft) => void;
  onBack: () => void;
}) {
  const base = `/api/merchants/${merchantId}/conversations/${conversationId}`;
  const [jumpRequested, setJumpRequested] = useState(0);
  const conversation = useQuery({
    queryKey: ["merchant", merchantId, "conversation", conversationId, "summary"],
    queryFn: async ({ signal }) => conversationSchema.parse(await readInbox(base, signal)),
    retry: false,
    refetchInterval: 5000,
  });
  const timeline = useInfiniteQuery({
    queryKey: ["merchant", merchantId, "conversation", conversationId, "timeline"],
    initialPageParam: null,
    queryFn: async ({ pageParam, signal }: { pageParam: string | null; signal: AbortSignal }) =>
      timelinePageSchema.parse(
        await readInbox(
          `${base}/timeline${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
          signal,
        ),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: conversation.isSuccess && !conversation.isError,
    retry: false,
    refetchInterval: 5000,
  });
  const items = chronologicalTimeline(timeline.data?.pages ?? []);
  const refresh = async () => {
    const result = await timeline.refetch();
    if (result.isError || !result.data) throw new Error("Timeline refresh failed");
    setJumpRequested((value) => value + 1);
    return result.data.pages[0]?.contextRevision ?? -1;
  };
  return (
    <section className="conversation-pane" aria-label="Selected conversation">
      <header className="conversation-header">
        <button
          type="button"
          className="icon-button mobile-back"
          aria-label="Back to conversations"
          onClick={onBack}
        >
          <ArrowLeft size={20} />
        </button>
        <span className="customer-avatar" aria-hidden="true">
          <UserRound size={20} />
        </span>
        <div className="conversation-heading">
          <h2>
            {conversation.data ? customerLabel(conversation.data.customerId) : "Conversation"}
          </h2>
          <span>
            <MessageCircle size={12} aria-hidden="true" />
            {conversation.data?.pageName ?? "Messenger"}
          </span>
        </div>
        <div className="conversation-header-actions">
          <button
            className="icon-button"
            type="button"
            aria-label="Refresh conversation"
            disabled={timeline.isFetching || conversation.isFetching}
            onClick={() => {
              void conversation.refetch();
              void timeline.refetch();
            }}
          >
            <RefreshCw size={17} aria-hidden="true" />
          </button>
          {conversation.data ? (
            <details className="customer-details">
              <summary>Details</summary>
              <dl>
                <dt>Messenger customer ID</dt>
                <dd>{conversation.data.customerId}</dd>
                <dt>Page</dt>
                <dd>{conversation.data.pageName}</dd>
              </dl>
            </details>
          ) : null}
        </div>
      </header>
      {conversation.isError ? (
        <div className="pane-empty" role="alert">
          <h3>Conversation unavailable</h3>
          <p>{conversation.error.message}</p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void conversation.refetch()}
            disabled={conversation.isFetching}
          >
            Retry conversation
          </button>
        </div>
      ) : (
        <>
          <ConversationTimeline
            items={items}
            loading={conversation.isPending || timeline.isPending}
            error={
              timeline.isRefetchError || (timeline.isError && !timeline.isFetchNextPageError)
                ? (timeline.error?.message ?? "History couldn’t load.")
                : null
            }
            olderError={timeline.isFetchNextPageError}
            loadingOlder={timeline.isFetchingNextPage}
            hasOlder={!!timeline.hasNextPage}
            refreshing={timeline.isFetching && !timeline.isFetchingNextPage}
            jumpRequested={jumpRequested}
            onLoadOlder={async () => {
              const result = await timeline.fetchNextPage();
              if (result.isError) throw new Error("Earlier messages couldn’t load");
            }}
            onRetry={() => void timeline.refetch()}
          />
          {conversation.isSuccess ? (
            <ConversationControls
              merchantId={merchantId}
              conversationId={conversationId}
              draft={draft}
              onDraftChange={onDraftChange}
              reviewedRevision={timeline.data?.pages[0]?.contextRevision ?? -1}
              historyAvailable={timeline.isSuccess}
              reviewMessages={refresh}
              onSent={() => setJumpRequested((value) => value + 1)}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
