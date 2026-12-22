# Full Meta development follow-up — 2026-11-02

The user authorized an audited increase in total experiment calls followed by full development evaluation and preparation of independent review evidence. Automatic replies remain disabled; only Meta inference on synthetic conversations/catalog with fake dispatch is in scope.

## Allowance amendment

`eval:raise-call-allowance` was tested against real disposable SQLite ledgers, including stale/replayed amendments, unchanged money and candidate limits, preserved uncertain attempts, halted-ledger rejection, atomic rollback and subprocess CLI validation. Local `bun run check` passed 163 tests, lint, workspace/script types and builds. PostgreSQL and Messenger behavior are outside this ledger change.

A consistent private SQLite snapshot was retained as `.local/meta-experiment-before-call-amendment-2026-11-02.sqlite`. The operator command raised the existing ledger's total allowance from 600 to 1,000, with before/after settings, timestamp and authorization reason retained atomically. The experiment ID, US$5 cost cap, US$0.50 non-token reserve and 600-call per-candidate cap were unchanged. All 478 existing attempts, 1,557,990 micro-USD charged/reserved and ten unsettled attempts were retained. No new experiment or reset was used.

## Frozen development run

The source, prompt, tool/output schemas, model settings, runtime, dataset and exact run plan are frozen in `.local/meta-development-2026-11-02-v5-dataset-v3-full/candidate.json`. This implementation fingerprint includes the reviewed ledger admission changes and operator command. It uses `ready-stock-tshirts-v5`, `tshirt-development-v3` and `muse-spark-1.3`, with provider-default sampling and minimal reasoning. The unchanged suite has 36 development fixtures in three languages repeated three times, for 108 expected results. Correction cancellations and their reservations remain part of the experiment.

This run retains the prior user attestation of sufficient free Meta credit and the same-day official standard pricing verification. Account balance/overage settings were not independently verified because the billing page stalled. The shared cost cap remains enforced per reservation; a larger call allowance does not guarantee completion if cost admission stops. Previous failed/incomplete evidence remains untouched.

## Full development results

All 108 expected results completed across three repetitions. Every result matched the frozen mechanical outcome/tool/claim/supersession expectations; there were zero automatically detected critical violations. The source digest still matched the frozen manifest after completion. No cases were removed or rescored.

| Language | Mechanical agreement | Healthy timing observations | Observed preparation p95 |
| --- | ---: | ---: | ---: |
| Bangla | 36/36 | 27 | 11.34 seconds |
| English | 36/36 | 27 | 11.49 seconds |
| Banglish | 36/36 | 27 | 11.78 seconds |

These decision counts meet the 95% mechanical threshold separately in each language. They do not establish human language/usefulness/grounding scores or zero semantic safety failures. Useful answers require all four rubric checks: factual support, appropriate resolution/clarification/handoff, understandable requested language and concise usable wording. Complete development requires at least 35/36 correct decisions and 33/36 useful responses separately per language; independent human scores are pending.

Timing uses the same healthy target themes as the historical development report: C01–C07, C10 and C14. It includes grouping and the corrected final target for C07, with cancelled initial runs retained separately. No slow or failed result was removed from that set. Each language had three superseded initial runs and zero healthy-target fallbacks. Nearest-rank p95 uses sorted index `ceil(0.95 * 27)`; the observed times meet the 15-second preparation target. This ends before fake dispatch and excludes production database/provider acceptance or delivery overhead. It is not a production latency claim.

The command exited 1 with aggregate status `incomplete`, not a release pass. Although all target cases completed without mechanical failures and no stop reason, the ledger has 19 unsettled attempts: the ten retained earlier attempts and nine new correction cancellations. Their usage cannot be reliably inferred, so the full reservations remain charged. The original summary was preserved unchanged.

The run added 279 reservations and 941,542 micro-USD (US$0.941542) charged/reserved. Of that, 835,792 micro-USD is known accounted usage and 105,750 micro-USD is reserved for the nine new cancelled attempts. The final shared ledger is 757 reservations, 2,499,532 micro-USD charged/reserved, 19 unsettled attempts and no halt. The 1,000-call allowance leaves 243 calls; cost admission headroom is 2,000,468 micro-USD after the US$0.50 non-token reserve. These are conservative experiment figures, not a provider invoice or account balance reconciliation.

## Independent review packet and remaining gates

The private run directory contains all 108 case artifacts, the frozen candidate manifest, the original summary, aggregate `review-summary.json`, `human-review.json`, and three readable packets: `human-review-bn.md`, `human-review-en.md` and `human-review-bn-Latn.md`. Each packet includes every repetition's synthetic input, proposal, model observations, expected behavior and validated catalog evidence, plus blank reviewer/scoring fields. They explicitly identify embedded conversation/catalog instructions as untrusted data.

A fluent independent reviewer must score every repetition for factual support, appropriate resolution, requested language, concise/useful wording, material fact precision/completeness and critical violations. Reviewers must record identity/date and evidence for failures, resolve disagreements, and avoid treating mechanical agreement or empty claim lists as proof of prose grounding. No reviewer was contacted; no human or independent model-judge scores were manufactured.

Independent held-out fixtures/evaluation remain uncreated/unrun. After human review, freeze the candidate before independent held-out construction and retain lineage for exposed failures. The held-out split must independently satisfy the accepted per-language quality and zero-critical gates. Unknown usage reconciliation remains open wherever reliable provider evidence can be obtained. Runtime credit admission, real-data retention/deletion, composed runtime acceptance and a controlled live automatic-reply pilot remain later stages. The SQLite experiment amendment is not a runtime spending policy. `AUTOMATION_RELEASE_READY` remains false.

Final local checks: `bun run check` passed lint, types, 163 tests and all builds. No live merchant writes, real customer model data or Messenger sends were used. The private ledger, backup, configurations and raw evidence remain ignored by Git.

## Owner review follow-up

After receiving the readable language packets, the owner reported “no issues for now we can move on.” The exact statement is retained in private `owner-review-attestation.json` as `no_issues_reported`, with no manufactured per-case scores or independence verification. Formal per-language human usefulness scoring remains unscored. Preparation of the next evaluation slice continues under the [held-out plan](held-out-evaluation.md); its independently authored fixtures have not yet been supplied. The experimental review form was set aside under ignored `.local/unreleased-review-tooling/`, and its local server was stopped.
