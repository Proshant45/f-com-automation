# Controlled Messenger conversation test

This operator-run test connects the frozen Meta candidate, live read-only catalog
and guarded Messenger channel for one owner-selected test conversation. General
automatic replies remain unreleased. Use invented product questions from the
owner's test account; other customers are outside this test authorization.

The private configuration contains `scope` (merchant/conversation UUIDs,
`startsAt`, `expiresAt`), `ownerUserId`, `experimentConfigPath`,
`expectedCandidateFingerprint`, `baselineCalls`, `maxCalls` and `catalog`.
The scope lasts at most fifteen minutes. Catalog configuration uses the existing
TrendMerch adapter schema. Configuration errors omit private content.

Use the existing experiment configuration and ledger, with its current audited
allowance, original cost cap and unresolved reservations. Set `baselineCalls` once
from that ledger before starting, and retain it across restarts. `maxCalls` is at
most twelve additional model reservations, including failed/cancelled attempts.
Other activity on the shared ledger reduces the remaining test allowance. The
test never raises allowances or creates another experiment. Current pricing and
the exact frozen candidate fingerprint must still validate.

Set `FCOM_MESSENGER_TEST_CONFIG` to the private JSON file when starting the API so
the existing conversation controls reflect the scoped test. Start the separate
test worker from the repository root:

```sh
bun --env-file=.env scripts/run-messenger-test.ts --allow-credit-use \
  --config /absolute/private/messenger-test.json
```

The worker verifies Page/app identity, current owner membership and the exact
conversation, then acquires a single-test process fence. It takes over and hands
back only that conversation, and waits for a fresh message. Earlier messages and
accepted replies are excluded from model context. The normal application worker
can continue assigning inbound receipts; it composes no automatic model/channel.
The test worker assigns receipts only for its selected merchant/conversation and
rejects empty or uninitialized ledger files before opening writable accounting.
Run it explicitly; do not put this operator command under an automatic restart
supervisor, since startup deliberately takes over and hands back the conversation.

Every automated attempt rechecks scope expiry alongside the normal ownership,
freshness, window and uncertain-send guards. Staff takeover pauses replies until
explicit handback. Expiry during preparation prevents dispatch. SIGINT/SIGTERM,
expiry or call exhaustion stops the test; graceful shutdown returns AI mode to
human control. After an abrupt crash, use takeover before restarting and preserve
uncertain actions for reconciliation. Stopping or expiry never authorizes a retry.
Loss of the checked-out process fence cancels active work. Sanitized failure
reports retain the operation and conversation ID; cleanup failures are reported
separately from the initiating fault.

Only fresh test text reaches Meta. The existing adapter uses Standard model
settings and `store:false`; this is not a zero-retention claim ([Meta response
storage](https://dev.meta.ai/docs/api-reference/responses/schemas)). Messages,
validated proposals and outgoing attempts remain in the existing inbox/action
ledger for review. No raw prompt review packets are written by this command.
V7 records operation names, attempt counts, durations and classified failures with
conversation/run IDs, without message/model/catalog text or tool arguments. Run
records distinguish budget exhaustion, deadline, repeated clarification and final
verification failure, rather than labelling every handoff as model unavailability.
This restricted experiment does not establish a real-customer retention policy,
human/held-out quality pass, general runtime spending policy or production release.

Synthetic smoke checks cover scope isolation, old-context exclusion, the closed
default gate and expiry during inference. Unit tests cover restart-preserved call
limits, cancellation, halted accounting, configuration and CLI opt-in. Actual
provider acceptance and customer receipt must be recorded separately.
