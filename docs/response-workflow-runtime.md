# Durable conversation responses

The live inbox now supports staff takeover, explicit handback and staff-written
replies. The PostgreSQL response workflow can run the existing bounded agent with
injected model, catalog and channel dependencies. Automatic customer replies are
**not released**: historical v5 matched mechanical development expectations; the
current v7 greeting/catalog and v6 size-only changes require new candidate evidence.
Independent held-out evaluation and formal human grounding/language scores remain
open. See the [current evidence](README.md#current-evaluation-boundary).
The deployed worker composes no live response model or automated channel and
consumes no model credits. Handback therefore displays **AI paused**.

## Inbound delivery and worker lifecycle

The API verifies `X-Hub-Signature-256` against exact request bytes before parsing.
It persists the accepted message batch in one PostgreSQL transaction before
acknowledgement. Unknown/unbound Pages and storage faults return 503; invalid
signatures return 401 and malformed envelopes return 400. The body limit is 1 MiB.
Duplicate message IDs are ignored within the same Page connection. Echoes,
delivery/read events and postbacks are ignored. Handshake URLs and raw payloads
are excluded from request logs; reverse-proxy logs must also avoid recording the
verification-token query string.

The durable message row is the pending receipt. A polling consumer locks pending
rows and serializes assignment per Page/customer inside a transaction. Crashes
leave uncommitted assignments pending; no queue publish is required after receipt
commit. Permanent processing errors stop the worker. Classified transient database
faults have a five-attempt budget with five-second backoff. Pending receipts remain
stored for recovery. Shutdown aborts polling, waits for in-flight work and closes
the database. The application worker does not initialize pg-boss or LangGraph;
their separate diagnostic worker runs only during the checkpoint smoke check.

## Data flow and ownership

1. The signed webhook accepts a deduplicated receipt. A database-generated
   acceptance sequence advances the conversation revision immediately, before
   worker assignment. Provider timestamps determine the 24-hour send window;
   receipt timestamps determine message grouping. Duplicates change neither.
2. The inbox worker assigns receipts durably. A released response composition
   waits three seconds of quiet, with a fifteen-second maximum fragment wait,
   and claims one run per conversation, receipt revision and control revision.
3. The runner uses recent incoming text and **accepted** outgoing replies. It
   limits context to twenty messages, twenty-four hours and twelve thousand
   characters, and fails to a handoff if the current turn cannot fit. Attachments
   become placeholders and current attachments hand off without a model call;
   there is no media understanding or customer-profile
   retrieval. A simple script/word heuristic selects Bangla, English or Banglish;
   language quality still needs evaluation. Snapshot message ordinals are local
   to the runner; database receipt/control revisions are dispatch authority.
4. New receipts or takeover invalidate an active run. Polling requests cancellation
   and a final database gate discards late results even when cancellation is
   ignored. Explicit handback starts a fresh preparation deadline without renewing
   the Messenger window. Interrupted preparations pause for staff rather than
   replaying paid work automatically. A provider acceptance already recorded
   before a crash completes its run without repeating the send.
5. Before sending, the workflow rechecks revision, control, unassigned receipts,
   connection enablement and window eligibility. Catalog answers reread referenced
   price/stock facts under a five-second bound within the preparation deadline.
   Changed/unavailable facts become one application-authored explanation and a
   staff handoff. Repeated clarification of the same missing field also hands off.
   Greetings and catalog lists are separate validated outcomes, so a greeting does
   not count as a missing-product clarification. Catalog copy uses only searched
   product names and makes no variant facts; those do not require detail reads.
6. The dispatcher commits an action ID and `sending` marker **before** the provider
   call. Accepted, rejected and uncertain outcomes are different persisted states.
   A final clock check follows that commit. Result status and conversation
   bookkeeping then commit atomically after the provider call; an interrupted
   result transaction leaves the original sending marker uncertain.
   A provider acceptance is not proof of customer delivery.

Receipt acceptance, assignment, staff control and dispatch use the same
PostgreSQL advisory fence for the Page/customer. Dispatch holds a session fence
across its bounded provider call, without an open database transaction. Takeover
committed before that gate prevents an AI send. If a send passed its gate first,
takeover waits for that attempt to finish; it cannot recall an already-started
provider request. Failed/ambiguous lock cleanup destroys the pooled connection.

Conversations start in human mode during this unreleased stage. Taking over
assigns the authenticated staff member. Only that assignee can reply or hand
back; the merchant owner can take over another assignee's conversation. Membership
is checked from the database for each operation. Revoked staff cannot continue.
Automatic operation on newly created conversations remains part of the future
reviewed release composition, rather than an environment-variable switch.

## Staff UI and sending

Open a conversation and choose **Take over**. Compose and review a reply, then
choose **Send reply**. The form binds the draft to the history/control revision
the staff member saw. New messages require another explicit review. The inbox
presents a single chronological timeline of incoming messages and Fcom outgoing
attempts. Sender labels distinguish customer, staff and AI. Failed or uncertain
attempts remain clearly marked; acceptance never claims customer delivery.
Ordering follows receipt/send-attempt time, with the customer's original sent
timestamp shown. Earlier history uses opaque keyset cursors that retain timestamp
precision and source identity.

The timeline API captures its incoming history revision before reading that
snapshot. Newly assigned or pending receipts cannot silently authorize an older
draft. Failed history/control requests pause sending. Draft text and unresolved
action IDs stay in the workspace session when switching conversations or loading
earlier history; nothing is written to browser local storage. The composer stays
below the scrollable timeline, while mobile navigation opens one conversation at
a time. Ctrl/Cmd+Enter sends except during IME composition.

The server supplies accepted-message previews and current assignment metadata.
**Assigned to me** uses the signed-in user's identity, never a query-supplied
user ID. **Needs staff** identifies pending human-controlled messages or a
handoff/send failure requiring attention. These filters do not track unread
messages. A selected conversation stays open when it leaves the current filter.
Full customer IDs are available under conversation details; the UI does not invent
names or fetch customer profiles.

The UI polls list/summary/timeline reads every five seconds, control every three
seconds and Page status every ten seconds. Attachment counts appear without media
downloads; text, including Bangla, is rendered as text. The original incoming-only
messages endpoint retains offset pagination.

Mutation endpoints require an authenticated session, exact configured Origin,
validated body and current merchant membership. They accept no caller-selected
sender identity. The server-bound Messenger adapter uses only `RESPONSE` within
the standard 24-hour window for both staff and agent content. It never uses
`HUMAN_AGENT` or other message tags. Partial outbound Page configuration fails
startup; deployments without any outbound configuration can still read the inbox.

The browser retains the same action ID/request across a transport failure.
Replaying it returns the stored outcome, not another provider send. An abandoned
`sending` row is uncertain. Uncertainty blocks subsequent sends and handback until
reconciliation. Messenger does not provide a documented idempotency key for this
path; these records prevent local retries but cannot prove exactly-once delivery.

## Reconciliation

An owner/operator must first inspect Messenger or authoritative provider evidence
to determine whether an uncertain action was accepted. Never infer that a timeout
means failure. Save a private JSON file (permissions `0600`) with the existing
merchant, conversation and owner IDs plus the exact action:

```json
{
  "merchantId": "merchant-uuid",
  "conversationId": "conversation-uuid",
  "ownerUserId": "existing-owner-id",
  "send": {
    "actionId": "action-uuid",
    "status": "accepted",
    "providerMessageId": "verified-provider-receipt-id"
  }
}
```

Use `"status": "rejected"` and omit `providerMessageId` only after confirming that
the action was not sent. Then run:

```sh
bun run responses:reconcile < /absolute/path/to/private-reconciliation.json
```

The command verifies owner membership and action/conversation scope, changes the
record atomically and leaves human control active. It sends nothing. There is no
public reconciliation endpoint or model tool. Conflicting repeated reconciliation
is rejected. When provider evidence is unavailable, leave the outcome uncertain.

## Verification and release boundary

`bun run smoke:responses` requires an isolated migrated PostgreSQL database, with
other workers stopped. It is included in `bun run smoke` and CI. Synthetic adapters
exercise receipt invalidation, duplicate action IDs, merchant/assignee/revoked
access, CSRF and window guards, concurrent run admission, takeover serialization,
late model output, interrupted preparation, changed stock, one-time handoff,
uncertain-send restart and owner reconciliation. Unit tests exercise bounded
channel requests and redaction. These prove software behavior, not model quality
or real outbound Messenger delivery.

The owner confirmed a working live staff reply on 2026-11-02. Browser checks on
the same date verified the unified inbox at 1440 × 960 and 320 × 640 CSS pixels,
keyboard focus in history, filter empty states, mobile back navigation, and a
Bangla draft retained after reopening the conversation. Blocking local API reads
verified that history/control failures pause sending and that recovery retains
the draft. Network failures now show a recovery action rather than raw transport
errors. These were interactive checks; repeatable browser automation, device
keyboard behavior and long-history scrolling remain unverified. One UI test
submission was rejected and remained visibly marked **Not sent**; this pass does
not establish a new successful provider send.

The additive migration retains existing incoming history, backfills its acceptance
revision and marks historical revisions handled. It creates no automatic sends.

Before enabling automatic replies, complete the accepted per-language correctness,
usefulness, critical-failure, cost and latency gates with a frozen Meta candidate
and independent held-out evidence. The PostgreSQL runtime credit ledger records
an operator-installed per-merchant ceiling. It is not composed into the worker,
and it is not the SQLite synthetic-experiment ledger. Compose merchant-bound
Meta, catalog, channel and that credit ledger only after the evidence gates
pass. Verify the released composition and real outbound delivery separately.
No model evaluation results were changed by this implementation.
