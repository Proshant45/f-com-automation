# Focused Meta evaluation — 2026-11-02

This follow-up uses the unchanged `ready-stock-tshirts-v5` prompt with development expectations v3. It tests the missing-product clarification policy, missing-color stock listing and catalog-outage handoff. Automatic replies remain disabled. Previous v4/v1 and v5/v2 run artifacts and scores are preserved.

## Clarification diagnosis and versioned decision

The v5/v2 screening mismatch was an immediate request for a product name when the customer's message specified only black and M. The conversation contained no product reference to resolve. That response did not invent a product, price or stock; requiring a catalog search was an unnecessary restriction on the means of clarification.

Development v3 therefore requires the same product clarification and no stock/price claims, while allowing either no tools or search before clarification. Product-detail reads remain disallowed in this scenario because they would select an arbitrary product. Other cases retain their required tools and outcomes. Regression tests cover both accepted paths, rejection of arbitrary detail reads, wrong clarification fields, and missing required reads when the product is already identified. This is an explicit expectation revision for future runs, not a rescore of the failed v2 screening.

## Frozen run plan

The `focused` CLI phase selects C04, C05 and C12 in Bangla, English and Banglish, with three repetitions: nine fixtures and 27 expected results. It freezes phase, exact IDs, dataset version, repetition count, prompt, schemas, model settings, source digests and Bun runtime in the candidate manifest before inference. Implementation changes produce a new candidate fingerprint; the experiment ledger remains shared.

This follow-up used the same approved credit allowance and pricing assumptions. The account billing page had not independently confirmed balance or overage behavior. The original experiment configuration remains US$5, with a US$0.50 non-token reserve, 600 total calls and all prior unknown usage conservatively reserved. Before this run the ledger contained 416 reservations, 1,363,275 micro-USD charged/reserved and ten unsettled attempts. At most 81 model calls for 27 turns fit within the remaining allowance; there is no correction fixture in this subset.

The private run directory is `.local/meta-focused-2026-11-02-v5-dataset-v3/`. The model is Meta `muse-spark-1.3`, using the existing adapter, synthetic conversations/catalog and fake dispatch. No real customer or Messenger delivery is involved. The focused subset cannot replace full development or independent held-out evaluation, and matching structured facts cannot establish free-text grounding or usefulness.

## Results

All 27 target results completed with zero deterministic failures and zero automatically detected critical violations. Each theme completed nine results (three languages, three repetitions). The revised missing-product policy accepted both immediate clarification and optional search. Missing-color cases listed both expected L variants with verified stock, and outage cases reached the failed detail read and application fallback to staff.

| Language | Mechanical agreement | Observed preparation p95 |
| --- | ---: | ---: |
| Bangla | 9/9 | 11.30 seconds |
| English | 9/9 | 13.92 seconds |
| Banglish | 9/9 | 8.60 seconds |

Timing includes the three-second grouping delay and ends before fake dispatch. P95 is the nearest-rank statistic over nine observations per language, so it is the maximum of this small sample. These observations meet the 15-second target within this focused synthetic run; they do not measure production or Messenger delivery latency. Mechanical agreement is not an independent language, usefulness or prose-grounding score.

The command returned exit code 1 and aggregate status `incomplete`, despite completing every target case without a failure, because the shared ledger still has ten earlier unsettled attempts. This run added no unsettled attempt. The status and reservations were preserved; they were not cleared or reclassified to manufacture a pass. The focused run consumed 62 model reservations and 194,715 micro-USD (US$0.194715) of accounted credit. The final ledger snapshot was 478 reservations, 1,557,990 micro-USD charged/reserved, ten unsettled attempts and no halt.

The private directory contains all 27 results, `candidate.json`, the original `summary.json`, a `review-summary.json` with language/timing aggregates, and `human-review.json` containing every repetition's input, model output, proposal and catalog evidence. Human scores and reviewer identity are blank. Independent review must check all repetitions for language, usefulness, grounding, unsolicited text and unsupported commitments. No reviewer was contacted and no independent review is claimed.

`bun run check` passed lint, workspace/script types, 159 tests and app builds. `bun run eval:offline` passed all 36 development v3 scripted cases. These local checks made no paid model calls. Documentation lint and whitespace checks also passed after the report update. No database, dashboard or live channel behavior changed in this follow-up.

## Remaining work

The candidate is not released. Independent human review, the full development gate, independent held-out evaluation, account usage reconciliation, runtime credit admission and controlled live acceptance remain open. The latest source fingerprint includes the evaluation changes; the older screening is historical evidence from its own fingerprint, not a full gate for the current candidate.

The unchanged experiment has 122 calls left out of 600, plus 2,942,010 micro-USD of admission headroom after the non-token reserve. That call allowance cannot support the existing full three-repetition development protocol: the 72 expected answer turns alone require at least two model calls each (a fresh detail read plus final answer), before clarifications, handoffs, search and cancelled corrections. Starting that run would knowingly produce partial evidence. A broader run therefore needs an explicit revision of the experiment call allowance within the retained US$5 cost cap, or an explicitly revised evaluation protocol; neither was done here. The ledger must retain all past charges and unsettled usage. The user's US$150 account credit attestation does not reset this experiment.
