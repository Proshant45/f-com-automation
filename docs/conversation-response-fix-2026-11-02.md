# Greeting and catalog-response correction — 2026-11-02

The owner's controlled conversation exposed two product failures: a greeting
asked for product/size/color, and a general catalog question received a handoff.
A later failure exhausted the test's call allowance but was recorded as
`model_unavailable`. General automatic replies remain unreleased.

## Changed behavior

The v7 response contract adds `greeting` and `catalog` alongside grounded variant
answers, clarifications and handoffs. The prompt directs greetings to a short
welcome and general product browsing to a broad ready-stock search. A customer
does not need to name a product before seeing the catalog. Greeting text is
application-authored. Catalog proposals identify up to five searched product IDs;
the application renders only those catalog names and a follow-up question.
Labels are explicitly quoted; control characters, bidi direction marks and
URL-like labels fail validation rather than introducing instructions into copy.
Arbitrary model prose cannot insert prices, stock, policies or other unsupported
facts into either outcome. No new write tool or provider is introduced.

An empty list requires a successful empty search; unseen products, failed searches
and fabricated empty results fail closed. Catalog listings are examples from a
bounded search, not an exhaustive inventory or in-stock guarantee. Price/stock
answers still require exact detail-backed claims and final dispatch verification.
Both new outcomes retain normal revision/control/window/cancellation checks.

Provider-independent model execution errors retain budget exhaustion separately
from model availability. The response run's existing reason field stores the
preparation or final-verification failure. Budget/provider/deadline handoffs use
copy about unavailable automatic assistance rather than falsely claiming a catalog
fact cannot be verified. Repeated clarification policy and staff takeover remain.

The ordinary and controlled-test workers log allowlisted operation names,
attempts, success/failure, durations and conversation/run IDs. Logs omit messages,
proposals, model responses, product IDs, search arguments, catalog payloads and
credentials. Preparation timing includes grouping; individual model/catalog and
final-verification timings are distinct. These records explain future failures
without retaining raw prompt review packets.
Observer failures are contained and cannot replace successful work or mask its
original fault. Blocked runs include the known cancellation/supersession reason.
Run-reason database writes occur outside provider-error classification, so
persistence faults propagate as infrastructure faults rather than model failures.

## Verification boundary

Focused regressions first failed on the missing greeting/catalog outcomes and
budget misclassification, then passed after the correction. Synthetic tests cover
grounded lists, fabricated/empty/failed searches, no variant facts in greetings,
the provider wire contract, budget classification and payload-free telemetry.
The PostgreSQL smoke exercises hello, catalog browsing and exhausted-budget
handoff through durable response records and synthetic channel acceptance.
`bun run check` passed lint, workspace/script types, 202 tests and all application
builds. All four PostgreSQL smoke suites passed on an isolated migrated database.

These checks prove the application paths, not actual-model intent or language
quality. No model credits or real Messenger sends were used for this correction.
The previous controlled-test allowance is exhausted. Before another authorized
live test, capture a fresh v7 candidate manifest and set a reviewed test allowance
within the retained shared experiment budget. Do not reuse v5/v6 quality scores
or reset the ledger or unresolved usage. Incoming webhooks are independent of
whether an automatic-response worker is running.
