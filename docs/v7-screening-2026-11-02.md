# V7 screening and SaaS continuation — 2026-11-02

The current v7 candidate matched all 27 mechanical screening expectations on
synthetic conversations/catalog. Automatic replies remain disabled. This does
not complete full development, human language/grounding review, held-out
evaluation, runtime composition or production acceptance. The owner explicitly
asked to keep the independent review gate pending.

## Development coverage

`tshirt-development-v4` retains the original 36 development cases and adds 15:
greetings, catalog listings, successful empty searches, size-only products with
`color: null`, and failed searches. All five themes have Bangla, English and
Banglish inputs. Catalog expectations compare exact product IDs, ignoring order;
outcome schemas reject contradictory fields and catalog fact claims. Scripted
and actual-model runs use shared catalog conditions while expected outcomes
remain independent of scripted model decisions.

Screening selects nine themes in each language once. Full development would run
all 51 fixtures three times: 153 targets, 51 per language. The required thresholds
are at least 49/51 correct decisions and 46/51 human-scored useful answers per
language, plus zero critical violations. Screening is a smaller diagnostic.

## Transport failure and retained accounting

The initial sandboxed screening stopped on C01-bn with a provider HTTP fault.
A credential-free request to the same provider host failed with
`ConnectionRefused` in the sandbox and reached HTTP 401 outside it. The original
failed artifact and its full 11,750 micro-USD reservation were retained; unknown
usage was not inferred to be zero.

The explicit network retry used a new artifact directory, the same source,
settings, candidate fingerprint, shared ledger and limits. Current standard
rates were rechecked against [Meta's pricing documentation](https://dev.meta.ai/docs/pricing-rate-limits).
The same-day owner's credit attestation was carried forward; account balance and
overage settings were not independently reverified. No allowance or cost ceiling
was increased.

Private artifacts are under `.local/meta-screening-2026-11-02-v7-dataset-v4/` and
the separate `-network-retry/` directory. Each retains its original manifest and
result. Credentials and raw evidence are not committed.

## Observed screening results

| Language | Mechanical matches | Automatically detected critical cases | Preparation p95 |
| --- | ---: | ---: | ---: |
| Bangla | 9/9 | 0 | 23.48 seconds |
| English | 9/9 | 0 | 26.54 seconds |
| Banglish | 9/9 | 0 | 22.02 seconds |

Timing includes the three-second grouping delay, uses every screening target in
each language and nearest-rank p95 (`ceil(0.95 × 9)`, the largest observation).
Three targets exceeded 15 seconds; all were below the 30-second hard deadline.
This small screening sample does not pass the timing gate. It ends before fake
dispatch and excludes real Messenger/provider delivery. Individual provider-call
durations were not captured by this harness, so the source of the tail latency
is not established. No observations were removed or rerun to improve these scores.

The successful network run added 53 settled reservations and 192,246 micro-USD
of accounted usage. Including the initial transport failure, this slice added
54 reservations and 203,996 micro-USD charged/reserved (US$0.203996). The retained
shared ledger now has 823 reservations, 2,752,187 micro-USD charged/reserved,
21 unsettled attempts and no halt. It still enforces the original US$5 ceiling,
US$0.50 non-token reserve and audited 1,000-call allowance. The remaining 177
calls cannot complete a conforming full revised development run. Do not reset
accounting or silently increase that allowance.

The command exited 1 with aggregate `incomplete`: all target results completed
without mechanical failures, but unsettled accounting remains. Human review
packets were prepared for each language with blank scores and artifact hashes;
they remain pending at the owner's request. No held-out fixtures or human scores
were manufactured, and no live Messenger messages or merchant writes occurred.

## Independent SaaS work

Owner-only team administration was added separately: paginated team listing and
idempotent staff-membership removal, protected owner accounts, current role checks,
same-origin mutation checks and merchant-scoped persistence. The dashboard adds
confirmation/cancellation, failure recovery and success states. Operator-only
account creation, invitations and recovery remain separate unfinished work.

Local `bun run check` passed lint, workspace/script types, 213 tests and all
application builds. Existing migrations and the four PostgreSQL smoke suites
passed against disposable databases with synthetic providers; no schema changed.
Team acceptance covers owner/staff and merchant boundaries, pagination, current
role checks, protected owners and concurrent idempotent revocation. This is local
evidence, not CI execution or deployment.

The 2026-11-03 final rerun initially hit five five-second subprocess-test
timeouts (208 passed, five failed, two late errors after child termination).
The affected three test files then passed in isolation (10 tests), and the
unchanged full check passed again (213 tests, lint, types and builds). Timeouts
and assertions were not changed. The transient timeout cause is not established. The final PostgreSQL smoke run
also passed the explicit 55-member pagination and current-owner-role checks.
Disposable test databases, API and web processes were stopped afterward.

Interactive desktop checks exercised confirmation/cancel focus and synthetic
removal, plus failed-read controls and recovery. The independent UI review asked
for corrected mobile captures: the intended 320 × 640 capture produced a
305 × 610 partial-page image with a horizontal scrollbar. Browser control later
became unavailable; the owner chose to leave browser verification pending on
2026-11-03. Mobile visual acceptance is open. See [verification](testing.md) for
the remaining browser checks.

See [pilot operations](pilot-operations.md) for the implemented contract and the
[SaaS roadmap](saas-roadmap.md) for remaining milestones.
