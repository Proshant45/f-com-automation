# Verification

Run commands from the repository root. See [AGENTS.md](../AGENTS.md) for required
checks by change type.

```sh
bun run check       # Biome, TypeScript, Bun tests, application builds
bun run eval:offline # Scripted response workflow cases; no model API or Page access
bun run eval:model   # Shows opt-in usage; never consumes credits without explicit arguments
bun run eval:raise-call-allowance # Audited operator command; private JSON on stdin, no model calls
bun run smoke       # Requires migrated PostgreSQL; starts its own diagnostic worker
bun run smoke:auth  # Only authentication and merchant isolation integration checks
bun run smoke:inbox # Only inbox persistence, recovery and isolation checks
bun run smoke:responses # Response control, sending and recovery with synthetic providers
bun run smoke:credit # Per-merchant runtime credit admission; no model calls or sends
bun run smoke:invitations # Staff invitation tokens, acceptance, revocation and rate limit
bun run smoke:onboarding # Registration, email verification and concurrent workspace creation
bun run smoke:web # Parse/link the JavaScript served by an already-running local dev server
bun run smoke:catalog # Disposable TrendMerch catalog HTTP acceptance; requires Go and Docker
```

`smoke:catalog` requires the sibling `../trendmerch-api` checkout (or
`TRENDMERCH_SOURCE_DIR`), cached Go dependencies and a local `postgres:16-alpine`
image in Docker's `default` context. It builds the IMS into a private temporary
directory, applies its migrations and installs synthetic fixtures in disposable
containers. The real Fcom adapter then checks public catalog reads, sale prices,
variant mapping, stock freshness and fail-closed behavior. Cleanup removes that
run's containers, data volumes, network and private runtime files. The sanitized
result is saved under git-ignored `.local/trendmerch-catalog-acceptance.json`.

After starting the local API and web app, run `bun run smoke:web`. This fetches
and links the development module graph at `APP_ORIGIN`, including workspace
contracts, and detects syntax errors or missing exports that an HTML HTTP 200
and a successful production build cannot detect. It does not execute browser
code or prove rendering, clicks or layout. Browser acceptance is still separate.
The dev server polls source changes because native filesystem notifications can
be missed for edits made through the workspace sandbox; stale cached contract
exports previously prevented the signup UI from loading.

The smoke check verifies the database migration, API readiness, queue processing in a separate Bun worker, and a LangGraph interrupt persisted in PostgreSQL. It stops the worker and resumes the saved workflow from another process. It then runs the authentication smoke check: real password sign-in, cookie handling, persisted sessions, expiry/logout, origin rejection, cross-merchant denial, membership revocation, staff provisioning rollback and database-backed throttling. The inbox smoke checks signed delivery, batch rollback, duplicate protection, concurrent processing, new-process recovery, pagination and cross-merchant denial. The response smoke adds durable control, dispatch fencing, handoff and uncertain-send recovery with synthetic providers. Diagnostic records and synthetic accounts are removed afterward. Run it against an isolated development/test database, with other workers stopped. CI runs the checkpoint, authentication, inbox, response, runtime-credit and invitation checks through `bun run smoke`.

The inbox smoke launches the application worker and verifies receipt processing and graceful shutdown. The checkpoint smoke uses a separate worker in `scripts/checkpoint-probe-worker.ts`.

Unit tests cover API readiness, authentication boundaries/configuration, trusted-proxy address selection, shared log redaction, graph suspension/confirmation, webhook signatures and parsing, mocked Page verification, inbox shutdown/failure handling, and the offline response behavior below. They use an in-memory checkpointer; only the smoke check verifies PostgreSQL persistence. Ordinary tests and smoke checks never call a model API, send real customer messages or create merchant orders. Model credits are used only by explicitly opted-in model evaluation commands; see the [development](meta-response-development.md) and [held-out](held-out-evaluation.md) procedures. Browser acceptance remains manual: check incorrect credentials, sign-in, reload, sign-out, missing/revoked merchant access, empty/populated inboxes, attachment placeholders and API failure/recovery at desktop and narrow widths.

Team route tests cover session-derived actors, validated inputs, exact mutation
Origin, protected-owner responses and infrastructure-failure redaction. The
authentication smoke suite additionally exercises real owner/staff sessions,
cross-merchant denial, two-page coverage over 55 memberships, protection of self
and another owner, current-role revalidation, concurrent idempotent removal and
preservation of the removed staff member's other-merchant membership.

Interactive team checks exercised confirmation/cancellation focus, a synthetic
removal and failed-read/recovery behavior. Desktop capture was reviewed. Mobile
visual acceptance remains pending: the requested 320 × 640 capture produced a
305 × 610 image with a horizontal scrollbar and partial-page framing. The DOM
measurement alone did not establish correct visible viewport geometry. On
2026-11-03 the owner chose to leave browser verification pending after local
browser control became unavailable. Recapture at the document top and verify
the actual viewport/scrollbar geometry before claiming narrow-layout acceptance.
Repeatable browser coverage and inbox draft preservation across the Team tab
also remain unverified interactively.

Account-recovery regressions cover malformed/empty/oversized link fragments,
reset/verification screen priority for signed-in and signed-out staff, session
lookup failure and rendered success/error navigation. These are server-rendered
component checks; they do not exercise browser clicks, hash-change events or
responsive layout. Browser verification remains pending at the owner's request.
The auth smoke creates two sessions before password reset and verifies both are
revoked through session/merchant APIs, including a second auth instance. It also
rejects reset-token replay, verifies the new password works, and completes email
verification with a signed-in session. No real mail is sent.

`bun run smoke:credit` is included in `bun run smoke`. It uses synthetic
merchants on the migrated database and removes them afterward. It checks
missing allowances, immutable ceilings, audited call-allowance increases,
money and call caps, concurrent reservations, cross-merchant isolation,
identical settlement replay, conflicting settlement, permanent halt and the
operator command's refusal to print its private reason. It does not call a
model, send a message or enable automatic replies. `bun run runtime:budget`
is the operator command; it is not a subscription or experiment-ledger tool.

`bun run smoke:invitations` checks owner-only token issuance, one-time acceptance,
attachment of an existing account without changing its password, revocation,
expiry replacement, cross-merchant denial and the accept rate limit.
Tokens are synthetic and removed with the test accounts.

`bun run smoke:onboarding` is included in `bun run smoke` and CI through that
command. It checks generic registration responses, absence of automatic sessions
or memberships, strict input/origin validation, real verification links, concurrent
idempotent creation, owner assignment, cross-account isolation, current ownership
and verification, rate limits and the absence of an AI credit allowance. Mail is
captured in memory; no email provider is contacted. Synthetic accounts and merchants
are removed afterward. Unit tests exercise Resend configuration, private outbox
permissions, request headers/content and stable idempotency keys. Mocked HTTP
coverage rejects provider errors, network faults, malformed/oversized receipts and
a stalled receipt body that must observe the eight-second timeout. Diagnostics and
shared logs exclude keys and raw responses. These tests use synthetic credentials
and no network access or real emails; they require no Resend SDK or SMTP package.
Rendered component checks cover verified/unverified workspace access and signup
availability. Browser clicks, responsive layout, actual Resend delivery and provider
sender authentication remain unverified. Browser verification remains deferred
by the owner.

To change the application schema, edit `packages/db/src/schema.ts`, run `bun run db:generate`, review the generated SQL, then run `bun run db:migrate`. The diagnostic smoke worker initializes its own LangGraph and pg-boss tables. The application worker does not initialize these services. Deployment migration permissions will be separated before production.

## Offline response evaluation

`bun run eval:offline` runs 51 versioned development cases (`tshirt-development-v4`):
17 scenarios expressed in Bangla, English and Banglish. Synthetic model scripts, an invented T-shirt
catalog, an in-memory conversation/control simulator and a fake channel exercise
answers, ambiguity, fragmented corrections, catalog failure, untrusted catalog
text and order/status handoff. Expected facts and outcomes are stored separately
from the model scripts. Missing/duplicate cases and mismatched outcomes fail the
diagnostic. The root unit-test command also runs this suite, so CI discovers it.

The original 36 cases remain. C18–C22 add greetings without catalog reads,
search-grounded product listings, successful empty searches, size-only products
with `color: null`, and failed searches that hand off rather than inventing an
empty catalog. Both scripted and actual-model development use the same synthetic
catalog conditions. Catalog scoring compares the exact expected product IDs,
ignoring order; listing no products after a nonempty search cannot pass. Outcome
schemas reject catalog price/stock claims and contradictory expectation fields.

Actual-model screening includes all five new themes plus C01/C04/C14/C17: 27
targets once. Full development repeats all 51 cases three times (153 targets,
51 per language). The 95% decision threshold requires at least 49/51 correct
decisions per language; 90% usefulness requires at least 46/51 human-scored useful
answers per language, with zero critical violations. Existing v5/v6 evidence is
historical and cannot qualify the revised implementation/dataset fingerprint.
Screening alone cannot establish either full-development gate.

The separate `@fcom/agent/response` entry point validates model/tool outputs,
allows only merchant-bound ready-stock search/detail reads and checks structured
price/stock claims against detail results. It bounds context, model requests,
tool attempts, read timeouts and the 30-second preparation deadline including
grouping. Cancellation and freshness/control/window checks discard invalidated
results. The fake dispatcher additionally exercises one-time handoff notices,
duplicate attempts, takeover and uncertain sends. These are local simulation
properties; database serialization, persistence/restart and provider delivery
are not established by them.

The channel simulation serializes attempts across conversation revisions and
classifies a send that exceeds five seconds as uncertain, pausing until
reconciliation. The price-change case includes an earlier accepted reply in
history before the catalog changes; its setup calls/sends are reported separately
from those of the scored target turn.

This is orchestration evidence. The scripts select known behavior by scenario ID;
they do not understand language or prove injection resistance of a real model.
Structured claim validation does not establish that arbitrary reply prose is
entailed by its references. The report therefore keeps `modelQuality: not_run`,
`heldOut: not_created`, `latency: not_measured` and
`releaseReadiness: not_established`, even when all scripted cases pass.
