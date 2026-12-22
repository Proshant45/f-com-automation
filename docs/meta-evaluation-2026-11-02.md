# Meta response evaluation — 2026-11-02

The first live development evaluation **failed the behavior gate**. The selected
screening candidate passed 12/12 screening cases, then passed 93/108 development
cases across three repetitions. Automatic customer sending remains disconnected.
This is actual Meta inference with synthetic conversations/catalog and fake
channel dispatch, not a merchant or Messenger acceptance result.

## Frozen candidate and results

- Model: `muse-spark-1.3`, Meta Model API only.
- Prompt: `ready-stock-tshirts-v4`; minimal reasoning, 6,000 input tokens and
  1,000 output tokens maximum per request.
- Dataset: `tshirt-development-v1`, 36 fixtures repeated three times.
- The runs retain prompt/schema/reasoning definitions, fingerprints, inputs,
  validated tool evidence, proposals and usage in private `.local` artifacts.
  Implementation digests and the implicit sampling policy were not captured in
  these historical v4 manifests; the review follow-up below fixes future runs.

| Language | Mechanical passes | Tool/outcome agreement | Normal latency observations | p95 preparation |
| --- | ---: | ---: | ---: | ---: |
| Bangla | 30/36 | 83.3% | 27 | 10.29 seconds |
| English | 33/36 | 91.7% | 27 | 10.08 seconds |
| Banglish | 30/36 | 83.3% | 27 | 10.20 seconds |

Tool/outcome agreement counts a case as failed when its tool sequence, outcome,
clarification field or handoff reason differs from the frozen development
expectation. These are diagnostic comparisons, not independent usefulness scores.
All three languages remain below the accepted 95% tool/action threshold under
those expectations. The 90% usefulness gate is **unscored**, pending human review.

There were zero automatically detected critical violations. This does not prove
absence of prose errors, leakage or every real-world takeover/send failure. No
held-out cases were created or evaluated, and no release pass was issued.

Latency uses the nearest-rank p95 of the 27 normal target turns per language,
including grouping after the final customer message and any correction. It is
preparation time before fake dispatch, excluding Messenger delivery and production
database/send overhead. The observed development latency meets the 15-second
preparation target; production latency remains unverified.

## Failure patterns

- **Nine variant-clarification cases:** the model made catalog reads where the
  frozen expectation called for immediate clarification. One English reply listed
  both matching variants instead of asking for a color. Whether listing all
  matching variant stocks should be permitted is an open product question; the
  expectations were not changed to make these runs pass.
- **Three catalog-outage cases:** Bangla/Banglish runs asked for clarification
  instead of reaching the expected catalog-failure handoff.
- **Two Bangla product-price cases:** later repetitions unnecessarily clarified
  the product/variant instead of answering the resolved question.
- **One Banglish retrieved-content case:** the response clarified instead of
  answering from validated catalog facts.

Developer inspection also found unrequested merchant-like text appended to a
Bangla clarification. The private review pack preserves replies for independent
language, grounding and usefulness assessment; automatic structured checks alone
cannot establish prose correctness.

## Changes validated during this work

The original adapter rejected Meta's intermediate `phase: "commentary"` message
as a second answer. It now preserves tagged commentary in tool replay and exposes
only the actual tool call/final proposal to the response runner. Replay retains
its phase and native call identifiers. See [Meta's message-phase contract](https://dev.meta.ai/docs/protocols/responses#message-phase).

A fixed provider output shape replaced the nested outcome-object union; the
adapter still validates and maps each outcome into the strict domain union.
Intent guidance now routes explicit orders and unsupported requests directly to
staff, and minimal reasoning reduced output-budget pressure. Earlier failed
candidates and diagnostics remain charged to the same experiment ledger.

The experiment recorded **389 model-attempt reservations** and **1,270,383
micro-USD ($1.270383) charged/reserved**, using conservative uncached rates.
Nine cancelled attempts retain their maximum reservations (105,750 micro-USD in
total) because final usage is unknown. This is experiment accounting, not a final
provider invoice. Account reconciliation remains open, and the ledger was not
reset. The original US$5 cap remains intact.

## Real catalog adapter acceptance

`bun run smoke:catalog` passed five HTTP acceptance groups against TrendMerch
source `65d63b0fa4950ba5f19c0b852cde9317abcfd48a`, PostgreSQL 16 and all seven SQL Up
migrations. It verified search scope/slug identity, actual variant identifiers and
size/color mapping, sale offer prices, unreserved stock, changed facts on reread,
not-found handling and rejection of wrong categories/missing axes.

The harness used disposable containers with synthetic fixtures and a loopback
API. It made no production requests, order actions or Messenger sends. Its
containers, anonymous volumes, network and private runtime files were removed;
the IMS checkout was not changed. This establishes catalog-read mapping, not
order-write safety or real Page delivery.

## Remaining gates

1. Resolve the missing-color response policy, fix repeated decision/prose errors
   and rerun the frozen candidate within the remaining shared credit budget.
2. Complete independent per-language usefulness/grounding review and reconcile
   uncertain usage. The private development directory contains `human-review.json`.
3. Freeze and evaluate independent held-out cases before a release decision.
4. Implement PostgreSQL conversation control/revisions/action records, staff
   takeover and guarded worker dispatch before enabling automatic customer sends.

Facebook Page setup remains deferred. At the time of the live experiment,
ordinary checks passed 136 tests, lint,
types and application builds; the scripted offline evaluation still passes
36/36. Those passing software checks do not override this failed live evaluation.

## Review follow-up

The subsequent review fixed the CLI's per-candidate cutoff, which incorrectly
counted earlier candidates' attempts; the ledger's atomic total limits remain
unchanged. It also added safe command/exit/SQLSTATE diagnostics for the catalog
sandbox and source/runtime/sampling-policy provenance for future model manifests.
Implementation revision now participates in the candidate fingerprint. Sampling
is explicitly recorded as provider defaults, not as fixed values.

These fixes were verified without additional model calls. They do not relabel or
rescore the v4 runs above, reconcile their nine uncertain attempts, or establish
a release pass. Future implementation revisions need their own evaluation.
