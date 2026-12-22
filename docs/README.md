# Documentation

Start with the [repository README](../README.md) for setup, workspace ownership
and the implemented product boundary. This index separates operating guides from
dated experiment records; historical reports retain their original results.

## Working guides

| Guide | Use it for |
| --- | --- |
| [Pilot operations](pilot-operations.md) | Staff provisioning, authentication and Facebook Page connection |
| [Verification](testing.md) | Unit/build checks, isolated PostgreSQL smoke suites and offline evaluation |
| [Response workflow](response-workflow-runtime.md) | Conversation ownership, dispatch guards, staff replies and uncertain-send reconciliation |
| [Meta development](meta-response-development.md) | Model/catalog adapters, private experiment configuration, budget ledger and provenance |
| [Held-out evaluation](held-out-evaluation.md) | Independent fixture authorship, frozen candidate binding and opt-in execution |
| [Controlled Messenger test](messenger-test.md) | One owner-selected conversation, fresh test text, expiry and a fixed call ceiling |
| [SaaS roadmap](saas-roadmap.md) | Ordered product milestones, completion criteria and outstanding launch decisions |

## Current evaluation boundary

Automatic replies remain disabled by `packages/inbox/src/release.ts`. The worker
composes no live model or automated channel. The v5 candidate matched all 108
mechanical development expectations. Its aggregate experiment remains incomplete
because unresolved usage stays reserved. The owner's no-issues attestation is
recorded separately from formal per-case human scores.

The controlled Page test exposed a real catalog mismatch: the merchant's product
defines size variants without a color option. Current v6 represents that absence
as `color: null` and permits verified size/price/stock answers without inventing a
color. Its regression and application checks pass; v5's historical model scores
do not qualify v6. The revised candidate needs its own development/human/held-out
evidence before general release.
One restricted v6 product-answer round trip has now been confirmed by the owner;
see the [controlled Messenger test record](controlled-messenger-test-2026-11-02.md)
for the initial mismatch, correction, timing and remaining limits.

V7 adds explicit greeting and catalog-list outcomes after a later owner test
exposed unnecessary variant questions and catalog handoffs. Listings use names
from successful searches without inventing price/stock claims. Budget exhaustion
is recorded distinctly, with payload-free operation/timing diagnostics. These
changes have synthetic coverage and a revised actual-model screening record. See the
[conversation follow-up](conversation-response-fix-2026-11-02.md).

The revised development dataset (`tshirt-development-v4`) contains 51 cases across
17 themes in all three languages. Screening now includes greetings, product
lists, empty/failed search and size-only products. This closes a coverage gap;
scripted success does not qualify the actual model. See [verification](testing.md).
Revised screening matched 27/27 mechanical expectations, with no automatically
detected critical violations. Its aggregate remains incomplete due to unsettled
usage, and preparation p95 exceeded the 15-second target. This is not full
development, human or held-out qualification. See the [v7 screening record](v7-screening-2026-11-02.md).

The held-out runner and its offline tests are implemented. An independently
authored dataset and a held-out model run are still missing. Formal per-language
human scoring, real-data retention/deletion and composed runtime/live
automatic-delivery acceptance remain open. Durable runtime credit admission is
implemented and uncomposed; it does not authorize a pilot. The
[full development report](meta-development-followup-2026-11-02.md) and
[held-out procedure](held-out-evaluation.md) contain the evidence and remaining
gates.

The historical held-out binding targets frozen v5. Before evaluating current v7,
freeze and establish its development evidence, then bind independently authored
and reviewed held-out inputs to that candidate. Preserve v5's private manifest,
shared experiment ledger and prior results. Source, manifest or lockfile edits
listed by `scripts/model-provenance.ts` change candidate identity; treat them as
an explicit candidate revision before attempting another evaluation.

## Historical records

| Record | Context |
| --- | --- |
| [V7 screening](v7-screening-2026-11-02.md) | Expanded development coverage, retained transport failure, 27 mechanical matches and unmet timing gate |
| [Controlled Messenger test](controlled-messenger-test-2026-11-02.md) | Real Page product answer, owner-confirmed receipt and v6 size-only correction |
| [Full development follow-up](meta-development-followup-2026-11-02.md) | Audited allowance amendment, v5/v3 results and owner review follow-up |
| [Focused evaluation](meta-focused-evaluation-2026-11-02.md) | Earlier 27-result subset and clarification expectation revision |
| [Response revision](meta-response-revision-2026-11-02.md) | v5 prompt changes and initial screening |
| [Initial evaluation](meta-evaluation-2026-11-02.md) | Failed v4 candidate; retained without rescoring |
| [Market research](s-commerce-feasibility-2026-10-30.md) | Original feasibility study; runtime/framework suggestions superseded by the implementation |

See the [glossary](../GLOSSARY.md) for domain terminology. Keep private
configuration, ledgers and raw evidence in the ignored `.local/` directory
or outside the repository.
