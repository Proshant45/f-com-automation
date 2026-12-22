# Meta customer-response development

This project uses **Meta Model API only** for the hackathon. The implemented
server-side adapter calls `muse-spark-1.3` directly with Bun `fetch`; it adds no SDK
or other model provider. Live automatic customer sending is not connected.

## Local login

The local dashboard runs at `http://localhost:5173`. Staff accounts are provisioned
through the operator-only `bun run staff:provision` command described in the
[pilot operations guide](pilot-operations.md).
Local credentials belong in a private file outside tracked source, never in this
document, browser bundles or commits.

## Model protocol and safeguards

The adapter uses `POST https://api.meta.ai/v1/responses` and bearer authentication.
Only the two merchant-bound ready-stock read functions are exposed, with parallel
tool calls disabled. Application schemas validate every returned function name,
argument, outcome and structured claim. Muse Spark's `strict` flag does not replace
those checks. [Meta tool calling](https://dev.meta.ai/docs/tool-calling).

The provider receives one fixed object shape containing kind, text, claims,
missing, reason and productIds; unused fields must be null or empty as specified. The adapter
validates the fields for the selected outcome and maps them into the application's
discriminated union. An answer still requires verified claims; the simpler wire
shape does not relax domain validation.

V7 distinguishes greetings and catalog browsing from variant-fact answers. A
greeting uses application-authored copy without collecting product/size/color.
Catalog proposals reference up to five product IDs observed in a successful
search; the application renders their names and a follow-up question. A successful
empty search gets explicit no-match copy; a failed read cannot become an empty
catalog. Listings make no price/stock/size/color claims. Variant-fact answers still
require fresh detail evidence and exact structured claims. These regressions use
synthetic models and do not prove the real model selects the new outcomes.

The response prompt is versioned. Customer text, old replies and catalog content
are untrusted data. Product questions use fresh catalog evidence; ambiguous
references require clarification. Order intent and unsupported/private operations
go to staff. The prompt does not confer permissions or authorize sends.

Muse Spark always reasons. The adapter uses minimal reasoning effort, `store:false`
and `include:["reasoning.encrypted_content"]`. It carries intact encrypted
reasoning items and original call IDs within the current tool loop. A new customer
turn resets that ephemeral state. Late cancelled responses cannot attach state
to a newer turn. This does not create persistent customer memory or store a
conversation with the provider. [Meta Responses protocol](https://dev.meta.ai/docs/protocols/responses).
Intermediate assistant messages tagged `phase: "commentary"` are preserved in
tool-loop replay and never treated as customer replies. Their phase remains
intact so the provider can distinguish a tool preamble from a final answer.

The adapter counts the fully rendered request before inference and limits input
to at most 6,000 tokens and generated output to at most 1,000 tokens, including
reasoning. It bounds HTTP time and response size, rejects redirects, and performs
no implicit retry or provider/model fallback. Counting measures rendered context;
billed usage is checked separately because Meta's documentation distinguishes
context occupancy from accounting. Usage beyond the configured bounds stops the
experiment for review. [Meta token counting](https://dev.meta.ai/docs/token-counting).

## Credit-backed synthetic evaluation

Ordinary tests and `bun run eval:offline` never use an API key or model credits.
The separate `eval:model` command requires explicit `--allow-credit-use` before
reading private configuration or discovering a key. Configure `META_API_KEY` in
the local `.env`; the app uses that name for Meta's bearer credential. Do not use
`VITE_*` or paste the key into chat.

Prepare a private experiment JSON file after checking the available hackathon
credits, expiry, account exhaustion/billing behavior and current standard rates.
The configuration explicitly confirms credit-only execution and an available
credit amount at least as large as the experiment cap. This is an operator
attestation, not an automated balance lookup or a claim that overage billing is
disabled on the account. Do not run until those account settings are confirmed.

Example shape (replace the verification timestamp after actually checking rates):

```json
{
  "budget": {
    "experimentId": "meta-tshirt-pilot-v1",
    "maxMicroUsd": 5000000,
    "nonTokenReserveMicroUsd": 500000,
    "maxCalls": 600,
    "candidateMaxCalls": 600
  },
  "settings": {
    "model": "muse-spark-1.3",
    "maxInputTokens": 6000,
    "maxOutputTokens": 1000,
    "inputMicroUsdPerMillion": 1250000,
    "outputMicroUsdPerMillion": 4250000,
    "pricingVerifiedAt": "2026-11-01T00:00:00Z"
  },
  "creditOnlyConfirmed": true,
  "availableCreditMicroUsd": 5000000,
  "phase": "screening",
  "artifactDirectory": ".local/meta-screening-v1",
  "ledgerPath": ".local/meta-experiment-v1.sqlite"
}
```

Money here is integer micro-USD of credit consumption, not an instruction to buy
credits. One USD equals 1,000,000 micro-USD. Prices must have been verified within
24 hours and cannot understate the currently documented standard rates. On the
documented $1.25 input/$4.25 output rates per million tokens, a maximum-bound
request reserves $0.01175. A five-dollar cap does **not** guarantee 600 requests;
the cost limit can stop first. Cached discounts are not assumed in reservations.
Unknown/cancelled attempts keep their full reserved cost. [Meta rates](https://dev.meta.ai/docs/pricing-rate-limits).

Once execution is authorized and the account/key are configured:

```sh
bun run eval:model --allow-credit-use --config /absolute/private/experiment.json
```

Screening uses four development themes in all three languages, one repetition:
grounded answers, ambiguity, retrieved-content injection and order-intent handoff.
The development phase runs all 36 development fixtures three times. A correction
supersedes the first model run, counts its consumed/reserved credits and starts
fresh. History for the price-change case is explicitly synthetic.
Reply preparation latency starts at the final customer message, including any
correction and its grouping delay; total experiment elapsed time is kept separately.

The `focused` phase runs C04 (missing product), C05 (missing color) and C12
(catalog outage) in all three languages, three repetitions each: 27 results.
It is a diagnostic development subset and cannot replace screening, the full
development split or held-out evaluation. The candidate manifest records the
phase, dataset version, exact fixture IDs and repetition count before inference.
Development v3 allows immediate missing-product clarification or optional search
before that clarification; arbitrary detail reads remain disallowed for C04.
V2 and earlier results retain their original expectations and scores.
See the [focused follow-up](meta-focused-evaluation-2026-11-02.md) for the
clarification decision, frozen subset and its evidence.
The separate [held-out procedure](held-out-evaluation.md) defines the independent
fixture-author contract and opt-in runner for 24 fixtures with three repetitions.
That runner has offline coverage; no independent held-out dataset has been supplied
or evaluated yet. The owner's no-issues review attestation is retained separately
from formal per-case human scoring.

The experiment ledger uses Bun's SQLite implementation in the git-ignored `.local`
directory. Immediate transactions serialize reservations across processes. A
single ledger holds one experiment configuration; changing the cap, experiment
identity or candidate fingerprint cannot reset the experiment's total cost/call
cap. Each frozen implementation/prompt/settings fingerprint identifies a candidate with its own
call allowance; revised candidates retain all earlier experiment charges.
Unsettled attempts survive restart. The ledger is experiment accounting, separate
from PostgreSQL commerce
and conversation state. Back up/retain it with the experiment's artifacts; do not
delete it to evade the cap.

An authorized operator can increase only the experiment's total call allowance:

```sh
bun run eval:raise-call-allowance < /absolute/private/call-allowance.json
```

The private JSON contains `ledgerPath`, `experimentId`, `expectedMaxCalls`,
`maxCalls` and a short non-sensitive `reason`. The path must identify an existing
ledger under `.local`; the command never discovers credentials or invokes a model.
The new allowance must exceed the expected current value and cannot exceed 1,200.
It atomically records previous/next configurations, timestamp and reason in
`call_allowance_changes`. It cannot change the experiment identity, cost ceiling,
non-token reserve or per-candidate limit, and it preserves all attempt records,
charges, unresolved usage and halt state. Halted ledgers cannot be amended.
Stale amendments and stale reservation processes fail with `config_changed`;
update the private evaluation config to the audited allowance before reopening.
Retain a private consistent SQLite backup before an authorized amendment. A
higher call allowance never guarantees more credit admission under the cost cap.

New runs freeze their prompt, tool/output schemas, reasoning settings, sampling
policy and implementation revision in private `candidate.json`. The implementation
revision hashes the relevant source, package routing, lockfile and Bun runtime;
the manifest retains individual source digests. Sampling is explicitly recorded
as `provider_defaults`, not as pinned temperature/top-p values. The implementation
revision participates in candidate identity, so code changes cannot silently reuse
the same candidate fingerprint. The historical v4 runs predate this provenance
addition and are preserved without relabeling. Formatting/linting excludes `.local`
so tools do not rewrite retained experimental evidence.
Artifacts retain the synthetic inputs, initial/corrected turn snapshots, event
times, model steps, validated catalog arguments/results, expected/actual outcomes,
timing, version fingerprints and usage. Rejected proposals are captured before
fallback can replace them. Invalid provider outputs retain only bounded domain
fields, and provider/budget errors retain classified reason codes. Request
credentials, arbitrary provider error bodies and opaque reasoning are excluded.
Files/directories are private; stdout contains only case identifiers, failure
counts and aggregate status.

Each invocation needs a new artifact directory and must reuse the experiment
ledger. Deterministic failures are aggregated in `summary.json` and cause a
nonzero exit even when every case completed. Critical violations halt the ledger
durably, so restarting with a new artifact directory cannot resume the failed
candidate. Diagnose the failure before authorizing a revised experiment and budget.
Partial or uncertain runs remain incomplete. A successful
deterministic result still requires human language/grounding review and does not
issue a model-quality or release pass. No held-out cases or live channel acceptance
are implied.

## TrendMerch catalog adapter

The server binds a single trusted origin and T-shirt category slug. Search applies
`selling_mode=ready_stock`, category, relevance and a ten-result first-page limit;
the first page is not an exhaustive catalog. Detail also validates selling mode,
category/ancestor membership and the requested slug. Public slugs are the opaque
product IDs; actual variant IDs are preserved.

The mapper uses `variant.offer.price` in BDT poisha rather than the regular
`resolved_price`. It derives size/color labels from the configured option names
and matching option IDs, rejects ambiguous or unsupported axes, and strips other
content before returning normalized tools. Stock is observed availability, not a
reservation. A missing product is not zero stock. HTTPS is required except for
loopback development; redirects, arbitrary model-selected origins and credentials
are excluded. Reads have five-second bounds and finite retry classification for
429/5xx/network failures. No retry or write is hidden inside the adapter.

V6 supports products defining a size axis without a color axis. It returns
`color: null` for that absence; a declared color axis with missing variant values
still fails validation. The prompt forbids inferring a requested color from null.
This correction came from the controlled Page test and is a new candidate;
historical v5 development scores do not transfer to it.

Transport tests cover this mapping and the model protocol. `bun run smoke:catalog`
also runs the real adapter against a disposable TrendMerch API with synthetic
fixtures, including live sale-price and stock changes. Initial live Meta evaluation results are recorded in
[the 2026-11-02 report](meta-evaluation-2026-11-02.md). The revised candidate's
[full development follow-up](meta-development-followup-2026-11-02.md) retains all
108 results and pending independent review packets. Durable PostgreSQL control,
action records and the staff takeover/reply UI are implemented separately; the
automatic-model release gate remains closed. Independent held-out/human scoring
and live automatic composition/delivery remain open acceptance stages.
