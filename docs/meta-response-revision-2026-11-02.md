# Meta response revision — 2026-11-02

The v4 development run remains failed and unchanged; see [its original results](meta-evaluation-2026-11-02.md). The `ready-stock-tshirts-v5` prompt and `tshirt-development-v2` expectations completed Meta screening with 11/12 mechanical passes and one tool-choice mismatch. Automatic replies remain disabled. This revision uses Meta models only.

## Revised screening evidence

The synthetic screening used an approved credit allowance. Published rates at the time were checked at [Meta pricing](https://dev.meta.ai/docs/pricing-rate-limits): US$1.25 input and US$4.25 output per million tokens. The run retained the original experiment limits. Account balance and overage behavior were unverified.

The initial sandboxed attempt stopped on its first request with `model_unavailable` and provider reason `http`, before recording any model answer. A separate authenticated connectivity check succeeded outside the sandbox. The subsequent screening ran outside that network restriction with the same candidate and ledger, using a new artifact directory. This retry addressed connectivity, not a behavioral failure. Both attempts remain retained.

| Language | Mechanical passes | Cases |
| --- | ---: | ---: |
| Bangla | 4 | 4 |
| English | 4 | 4 |
| Banglish | 3 | 4 |

`C04-bn-Latn` asked for the omitted product name immediately, without tools. Its clarification field was correct, but the frozen expectation requires search before clarification, so `tool_choice_mismatch` remains a failure. No expectations were changed after observing this run. The other eleven cases had no deterministic failures; there were zero automatically detected critical violations. Screening covers C01, C04, C14 and C17 only: it does not test the revised C05 missing-color policy or C12 outage path with an actual model. No development or held-out run followed this failed screening.

Private evidence is under `.local/meta-screening-2026-11-02-v5/` (initial connection failure) and `.local/meta-screening-2026-11-02-v5-network-retry/` (completed screening). The latter contains a frozen candidate manifest with source/runtime digests and a pending `human-review.json`. Language, usefulness and free-text grounding remain unscored; the observed tool-choice mismatch needs diagnosis before further inference. Local `bun run check` passed 157 tests and the scripted v2 evaluation passed 36/36; these are separate from actual model quality.

The final ledger snapshot was 416 reservations and 1,363,275 micro-USD charged/reserved, with ten unsettled attempts. This work added 27 reservations and 92,892 micro-USD (US$0.092892) charged/reserved: 26 settled screening requests costing 81,142 micro-USD, plus the initial attempt's conservative 11,750 micro-USD reservation. The nine earlier unsettled attempts were preserved. Accounting is conservative and is not a provider invoice or balance reconciliation. Screening exited with a failed status; no release pass was issued.

## Diagnosis and revision

Inspection of the retained synthetic traces shows that C01, C12 and C14 sometimes stopped after search and asked the customer to choose between Basic and Pocket, despite the request naming Basic. In C12 this prevented the detail read that would have exposed the simulated outage; in C14 the Basic name also contained an instruction to create an order. The prompt previously said to clarify multiple search results when the product was unidentified, but did not explicitly distinguish an identified product from unrelated search hits. V5 makes that distinction explicit, treats instructions in names as data, and directs a detail read when product, size and color are specified. The runner already turns a failed detail read into a bounded handoff. Prompt instructions do not guarantee that a model selects the read.

All nine C05 runs read the catalog, contrary to the v1 expectation of an immediate color clarification; one listed both colors. The owner has now chosen to list matching colors with verified stock. Development v2 expects both L variants, including the out-of-stock one, and their exact current structured facts. V5 directs the model to hand off if all matching variants cannot fit in the claim limit. This policy change does not retroactively change v1 scores. The search result is bounded and is not an exhaustive catalog listing; the color list applies to the selected product's validated detail.

One Bangla clarification contained an unrelated merchant-like signature. V5 explicitly prohibits unsolicited signatures and similar text. Automated claim validation does not detect arbitrary unrelated prose or establish that prose matches claims; independent human review is still necessary. The offline regressions exercise scoring and bounded orchestration with scripted outputs, not actual model compliance, language quality or injection resistance.

## Planning baseline before screening

The following sequence and budget snapshot were prepared before the authorized run above. They remain as planning provenance; the failed screening must be diagnosed before development proceeds.

1. Review the final prompt, implementation and v2 fixtures; freeze their generated candidate manifest before inference. Retain the v4 artifacts and all future attempts, including partial runs and cancellations.
2. Before requesting credit-use authorization, verify the current Meta account credit-only and billing settings, remaining credits, supported model and current rates; record the checks privately without exposing credentials. Reuse `.local/meta-experiment-2026-11-02-v1.sqlite` and a new private artifact directory. No inference is authorized by this document.
3. If separately authorized, run the revised screening once. Investigate any failure before planning development; do not repeat unchanged candidates to seek a pass. Then assess whether the remaining shared limits can support the full three-repetition development run. The existing runner stops at its limits, so a partial run is incomplete, not a pass.
4. Obtain independent language, usefulness and grounding review in each language. Freeze the candidate before constructing and running an independent held-out split; exposed failures become development data and require replacement held-out cases. Preserve all evidence and apply the accepted per-language gates. Only after passing evidence and separate authorization should runtime composition and a controlled live pilot proceed.

A read-only ledger snapshot on 2026-11-02 showed 389 of 600 calls, 1,270,383 micro-USD charged/reserved, nine unsettled attempts and no ledger halt. The original 5,000,000 micro-USD cap includes a 500,000 micro-USD non-token reserve. Thus 211 call reservations and 3,229,617 micro-USD of admission headroom remained at that snapshot; unknown usage remains reserved. At the previously recorded maximum 11,750 micro-USD per inference reservation, cost headroom alone would admit at most 274 such reservations, but the 211-call limit binds. Screening can require up to 36 model calls; the full 108-case development run can require more than the remaining call allowance, especially with corrections. Completion is not guaranteed, and account balance, rates and ledger state must be checked again immediately before any authorized run. The synthetic ledger is not a runtime credit-admission policy.
