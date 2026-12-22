import type { TimelineItem } from "@fcom/contracts";
import { ArrowDown, FileImage, MessageCircle } from "lucide-react";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { dayLabel, sendStatusLabel, shortTime } from "./inbox-presentation.ts";

export function ConversationTimeline({
  items,
  loading,
  error,
  olderError,
  loadingOlder,
  hasOlder,
  onLoadOlder,
  onRetry,
  refreshing,
  jumpRequested,
}: {
  items: TimelineItem[];
  loading: boolean;
  error: string | null;
  olderError: boolean;
  loadingOlder: boolean;
  hasOlder: boolean;
  onLoadOlder: () => Promise<void>;
  onRetry: () => void;
  refreshing: boolean;
  jumpRequested: number;
}) {
  const scroll = useRef<HTMLElement>(null);
  const pinned = useRef(true);
  const olderHeight = useRef<number | null>(null);
  const previousJump = useRef(jumpRequested);
  const [atLatest, setAtLatest] = useState(true);
  const firstKey = items[0] ? `${items[0].kind}:${items[0].id}` : "";
  const lastKey = items.at(-1) ? `${items.at(-1)?.kind}:${items.at(-1)?.id}` : "";
  const bounds = `${firstKey}|${lastKey}`;
  const previousBounds = useRef("");
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const changed = previousBounds.current !== bounds;
    previousBounds.current = bounds;
    if (previousJump.current !== jumpRequested) {
      previousJump.current = jumpRequested;
      pinned.current = true;
      olderHeight.current = null;
      element.scrollTop = element.scrollHeight;
      setAtLatest(true);
    } else if (olderHeight.current !== null && changed) {
      element.scrollTop += element.scrollHeight - olderHeight.current;
      olderHeight.current = null;
    } else if (pinned.current && changed) element.scrollTop = element.scrollHeight;
  }, [bounds, jumpRequested]);
  return (
    <div className="timeline-container">
      {error ? (
        <div className="inline-notice danger" role="alert">
          <span>{error} Sending is paused until the latest history loads.</span>
          <button type="button" className="text-button" onClick={onRetry} disabled={refreshing}>
            Retry history
          </button>
        </div>
      ) : null}
      <section
        ref={scroll}
        className="conversation-timeline"
        aria-label="Conversation timeline"
        aria-busy={loading || loadingOlder}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Native keyboard scrolling requires this history region to receive focus, including when it has no buttons.
        tabIndex={0}
        onScroll={(event) => {
          const element = event.currentTarget;
          const bottom = element.scrollHeight - element.scrollTop - element.clientHeight < 64;
          pinned.current = bottom;
          setAtLatest(bottom);
        }}
      >
        {loading ? (
          <div className="timeline-loading" role="status">
            <span className="skeleton-message" />
            <span className="skeleton-message outgoing" />
            <span className="skeleton-message" />
            <span className="sr-only">Loading conversation…</span>
          </div>
        ) : items.length === 0 && !error ? (
          <div className="pane-empty">
            <MessageCircle size={28} aria-hidden="true" />
            <h3>No messages yet</h3>
            <p>New messages will appear here after they are received and processed.</p>
          </div>
        ) : (
          <>
            {hasOlder ? (
              <div className="older-messages">
                <button
                  type="button"
                  className="text-button"
                  disabled={loadingOlder || refreshing}
                  onClick={async () => {
                    const element = scroll.current;
                    olderHeight.current = element?.scrollHeight ?? null;
                    try {
                      await onLoadOlder();
                    } catch {
                      olderHeight.current = null;
                    }
                  }}
                >
                  {loadingOlder
                    ? "Loading earlier messages…"
                    : olderError
                      ? "Retry earlier messages"
                      : "Load earlier messages"}
                </button>
                {olderError ? (
                  <p role="alert">
                    Earlier history couldn’t load. Your current messages are still here.
                  </p>
                ) : null}
              </div>
            ) : items.length > 0 ? (
              <p className="timeline-start">Start of this Fcom conversation</p>
            ) : null}
            <ol className="timeline-list">
              {items.map((item, index) => {
                const previous = items[index - 1];
                const showDay =
                  !previous ||
                  new Date(previous.occurredAt).toDateString() !==
                    new Date(item.occurredAt).toDateString();
                return (
                  <Fragment key={`${item.kind}:${item.id}`}>
                    {showDay ? (
                      <li className="timeline-day">
                        <span>{dayLabel(item.occurredAt)}</span>
                      </li>
                    ) : null}
                    <li className={`timeline-message ${item.kind} ${item.status}`}>
                      <div className="message-bubble">
                        <span className="message-author">
                          {item.author === "customer"
                            ? "Customer"
                            : item.author === "staff"
                              ? "Staff"
                              : "AI assistant"}
                        </span>
                        {item.text ? <p dir="auto">{item.text}</p> : null}
                        {item.attachmentCount > 0 ? (
                          <div className="attachment-placeholder">
                            <FileImage size={18} aria-hidden="true" />
                            <span>
                              {item.attachmentCount} attachment
                              {item.attachmentCount === 1 ? "" : "s"}
                              <small>Preview unavailable</small>
                            </span>
                          </div>
                        ) : !item.text ? (
                          <p className="message-unavailable">Message content unavailable</p>
                        ) : null}
                        <div className="message-meta">
                          <time
                            dateTime={item.sentAt}
                            title={new Date(item.sentAt).toLocaleString()}
                          >
                            {shortTime(item.sentAt)}
                          </time>
                          {item.kind === "outgoing" ? (
                            <span
                              title={
                                item.status === "accepted"
                                  ? "Messenger accepted this reply. Customer delivery and read status are not available."
                                  : undefined
                              }
                            >
                              {sendStatusLabel[item.status]}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      {item.status === "uncertain" || item.status === "sending" ? (
                        <p className="message-recovery">
                          Check Messenger before sending this again. An operator can reconcile its
                          status.
                        </p>
                      ) : null}
                    </li>
                  </Fragment>
                );
              })}
            </ol>
          </>
        )}
      </section>
      {!atLatest && items.length > 0 ? (
        <button
          className="jump-latest"
          type="button"
          onClick={() => {
            const element = scroll.current;
            if (element) element.scrollTop = element.scrollHeight;
            pinned.current = true;
            setAtLatest(true);
          }}
        >
          <ArrowDown size={14} aria-hidden="true" />
          Latest messages
        </button>
      ) : null}
    </div>
  );
}
