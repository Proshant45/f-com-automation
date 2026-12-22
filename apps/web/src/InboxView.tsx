import {
  type conversationFilterSchema,
  conversationListSchema,
  type MerchantAccess,
  pageConnectionsSchema,
} from "@fcom/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Inbox,
  MessageCircle,
  RefreshCw,
  Search,
  UserRound,
  X,
} from "lucide-react";
import { useState } from "react";
import { emptyReplyDraft, type ReplyDraft } from "./ConversationControls.tsx";
import { ConversationPane } from "./ConversationPane.tsx";
import {
  activityTime,
  customerLabel,
  previewLabel,
  searchConversations,
} from "./inbox-presentation.ts";
import { readInbox } from "./inbox-request.ts";

type Filter = ReturnType<typeof conversationFilterSchema.parse>;
const filters: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "needs_staff", label: "Needs staff" },
  { value: "mine", label: "Assigned to me" },
];
export function InboxView({ merchant }: { merchant: MerchantAccess }) {
  const base = `/api/merchants/${merchant.id}`;
  const [offset, setOffset] = useState(0);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, ReplyDraft>>({});
  const pages = useQuery({
    queryKey: ["merchant", merchant.id, "pages"],
    queryFn: async ({ signal }) =>
      pageConnectionsSchema.parse(await readInbox(`${base}/pages`, signal)),
    retry: false,
    refetchInterval: 10000,
  });
  const conversations = useQuery({
    queryKey: ["merchant", merchant.id, "conversations", filter, offset],
    queryFn: async ({ signal }) =>
      conversationListSchema.parse(
        await readInbox(`${base}/conversations?offset=${offset}&filter=${filter}`, signal),
      ),
    retry: false,
    refetchInterval: 5000,
  });
  const items = conversations.data?.items ?? [];
  const needsStaffCount = items.filter((i) => i.needsStaff).length;
  const mineCount = items.filter((i) => i.assignedToMe).length;
  const filteredItems = searchConversations(items, search);
  return (
    <section className="inbox-content" aria-labelledby="page-title">
      <div className="inbox-title-row">
        <div>
          <h1 id="page-title">Inbox</h1>
        </div>
      </div>
      <details className="page-connection-details">
        <summary>
          <span>
            <MessageCircle size={15} aria-hidden="true" />
            {pages.isPending
              ? "Checking Page setup…"
              : pages.isError
                ? "Page setup unavailable"
                : pages.data.length === 0
                  ? "Connect a Facebook Page"
                  : pages.data.map((page) => page.pageName).join(", ")}
          </span>
          <span className="connection-detail-label">
            Page details
            <ChevronDown size={14} aria-hidden="true" />
          </span>
        </summary>
        {pages.isError ? (
          <div className="inline-notice danger" role="alert">
            <span>Page setup couldn’t load.</span>
            <button
              className="text-button"
              type="button"
              disabled={pages.isFetching}
              onClick={() => void pages.refetch()}
            >
              Retry Page setup
            </button>
          </div>
        ) : pages.data?.length === 0 ? (
          <p>Ask your operator to connect the pilot Page. New messages will then appear here.</p>
        ) : (
          <ul>
            {pages.data?.map((page) => (
              <li key={page.id}>
                <strong>{page.pageName}</strong>
                <span>
                  Identity and subscription checked{" "}
                  <time dateTime={page.verifiedAt}>
                    {new Date(page.verifiedAt).toLocaleString()}
                  </time>
                </span>
                <span>
                  {page.lastReceivedAt ? (
                    <>
                      Last received{" "}
                      <time dateTime={page.lastReceivedAt}>
                        {new Date(page.lastReceivedAt).toLocaleString()}
                      </time>
                    </>
                  ) : (
                    "Waiting for the first incoming message"
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </details>
      <div className={`inbox-workspace ${selectedId ? "has-selection" : ""}`}>
        <section className="conversation-list" aria-label="Conversations">
          <header className="list-header">
            <h2>Conversations</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="Refresh conversations"
              disabled={conversations.isFetching}
              onClick={() => void conversations.refetch()}
            >
              <RefreshCw size={15} aria-hidden="true" />
            </button>
          </header>
          <div className="conversation-search-box">
            <Search size={14} aria-hidden="true" className="search-icon" />
            <input
              type="search"
              aria-label="Search conversations"
              placeholder="Search by customer or message…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search ? (
              <button
                type="button"
                className="clear-search-btn"
                aria-label="Clear search"
                onClick={() => setSearch("")}
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <fieldset className="conversation-filters">
            <legend className="sr-only">Filter conversations</legend>
            {filters.map((option) => {
              const count =
                option.value === "all"
                  ? items.length
                  : option.value === "needs_staff"
                    ? needsStaffCount
                    : mineCount;
              return (
                <button
                  type="button"
                  key={option.value}
                  aria-pressed={filter === option.value}
                  onClick={() => {
                    setFilter(option.value);
                    setOffset(0);
                  }}
                >
                  {option.label}
                  {items.length > 0 ? <span className="filter-count">({count})</span> : null}
                </button>
              );
            })}
          </fieldset>
          <div className="conversation-list-scroll">
            {conversations.isPending ? (
              <div className="list-loading" role="status">
                {[1, 2, 3].map((i) => (
                  <span key={i} className="skeleton-row" />
                ))}
                <span className="sr-only">Loading conversations…</span>
              </div>
            ) : conversations.isError ? (
              <div className="list-empty" role="alert">
                <h3>Inbox couldn’t load</h3>
                <p>{conversations.error.message}</p>
                <button
                  className="secondary-button"
                  type="button"
                  disabled={conversations.isFetching}
                  onClick={() => void conversations.refetch()}
                >
                  Try again
                </button>
              </div>
            ) : items.length === 0 ? (
              <div className="list-empty">
                <Inbox size={24} aria-hidden="true" />
                <h3>
                  {filter === "mine"
                    ? "Nothing assigned to you"
                    : filter === "needs_staff"
                      ? "No conversations need staff"
                      : "Your inbox is ready"}
                </h3>
                <p>
                  {filter === "all"
                    ? "New Messenger conversations will appear here."
                    : "Choose All to browse your other conversations."}
                </p>
                {filter !== "all" ? (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setFilter("all");
                      setOffset(0);
                    }}
                  >
                    View all conversations
                  </button>
                ) : null}
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="list-empty">
                <Search size={24} aria-hidden="true" />
                <h3>No matching conversations</h3>
                <p>Try searching for a different customer ID or keyword.</p>
                <button type="button" className="text-button" onClick={() => setSearch("")}>
                  Clear search
                </button>
              </div>
            ) : (
              <ul>
                {filteredItems.map((conversation) => (
                  <li key={conversation.id}>
                    <button
                      type="button"
                      className={`conversation-row ${conversation.needsStaff ? "is-urgent" : ""}`}
                      aria-pressed={selectedId === conversation.id}
                      onClick={() => setSelectedId(conversation.id)}
                    >
                      <span className="customer-avatar small" aria-hidden="true">
                        <UserRound size={17} />
                      </span>
                      <span className="conversation-row-content">
                        <span className="conversation-row-top">
                          <strong>{customerLabel(conversation.customerId)}</strong>
                          <time
                            dateTime={conversation.lastActivityAt}
                            title={new Date(conversation.lastActivityAt).toLocaleString()}
                          >
                            {activityTime(conversation.lastActivityAt)}
                          </time>
                        </span>
                        <span className="conversation-preview" dir="auto">
                          {previewLabel(conversation)}
                        </span>
                        <span className="conversation-row-bottom">
                          <span
                            className={`assignment-tag ${conversation.needsStaff ? "needs-staff" : ""}`}
                          >
                            {conversation.needsStaff
                              ? "Needs staff"
                              : conversation.assignedToMe
                                ? "Assigned to you"
                                : (conversation.assigneeName ??
                                  (conversation.mode === "ai" ? "AI mode" : "Unassigned"))}
                          </span>
                          <span>
                            {drafts[conversation.id]?.text
                              ? "Draft saved in this session"
                              : conversation.pageName}
                          </span>
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <footer className="list-pagination">
            <span>
              {conversations.data && !conversations.isError
                ? conversations.data.items.length > 0
                  ? `${offset + 1}–${offset + conversations.data.items.length} shown`
                  : "No conversations"
                : "Messenger inbox"}
            </span>
            <div>
              <button
                type="button"
                className="icon-button"
                aria-label="Previous conversations"
                disabled={offset === 0 || conversations.isFetching}
                onClick={() => setOffset(Math.max(0, offset - 50))}
              >
                <ChevronLeft size={17} />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label="Next conversations"
                disabled={
                  !conversations.data?.nextOffset ||
                  conversations.isError ||
                  conversations.isFetching
                }
                onClick={() => {
                  if (conversations.data?.nextOffset) setOffset(conversations.data.nextOffset);
                }}
              >
                <ChevronRight size={17} />
              </button>
            </div>
          </footer>
        </section>
        {selectedId ? (
          <ConversationPane
            key={selectedId}
            merchantId={merchant.id}
            conversationId={selectedId}
            draft={drafts[selectedId] ?? emptyReplyDraft}
            onDraftChange={(update) =>
              setDrafts((current) => ({
                ...current,
                [selectedId]: update(current[selectedId] ?? emptyReplyDraft),
              }))
            }
            onBack={() => setSelectedId(null)}
          />
        ) : (
          <section className="conversation-pane pane-placeholder" aria-label="Conversation">
            <div className="pane-empty">
              <span className="empty-conversation-icon">
                <MessageCircle size={30} aria-hidden="true" />
              </span>
              <h2>Your next conversation starts here</h2>
              <p>
                Select a customer to see their messages,
                <br />
                take over, and send a reply.
              </p>
              <span className="empty-short-note">Reply controls show current ownership.</span>
            </div>
          </section>
        )}
      </div>
    </section>
  );
}
