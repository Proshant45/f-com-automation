# Engineering standards

These instructions apply throughout this repository. Follow more specific directory instructions where present. Explicit user instructions take precedence. Deliver the smallest complete change that meets the requested behavior and preserves existing contracts.

## Before changing code

1. Read `README.md` for setup, module responsibilities and the current implementation boundary. Read the affected source, its callers and relevant tests before designing a change.
2. Inspect `git status` and preserve unrelated changes. Identify the expected behavior, failure cases and verification needed. Resolve routine implementation choices independently; ask when an unresolved product decision materially changes behavior.
3. Use `package.json`, workspace manifests, `bunfig.toml`, `tsconfig.base.json`, `biome.json` and `.editorconfig` as the sources of truth for commands, dependencies and tooling settings. Use Bun for installation, scripts, application execution and tests; maintain `bun.lock`.
4. When a library or provider API is involved, inspect the installed version and its types/source. Consult current official documentation for unresolved behavior. Verify compatibility with Bun before adding a dependency.

## Design and implementation

- Keep the platform independent of any merchant's IMS. Put provider-specific formats and behavior behind explicit adapters; expose business operations through narrow, typed contracts.
- Keep HTTP handling, workflow orchestration, domain decisions and external I/O separate. Enforce business rules in application code shared by all entry points. Framework checkpoints are execution state, not the authoritative order ledger.
- Prefer cohesive modules, named dependencies and straightforward composition. Extract abstractions when they encapsulate a real policy or repeated behavior; avoid generic repositories, pass-through layers and speculative extension points.
- Make invalid states difficult to represent. Use discriminated unions for distinct outcomes and state transitions. Represent money with explicit currency and integer minor units or an appropriate decimal representation; preserve external identifiers as opaque values.
- Name functions for their effects and results. Keep functions focused, make side effects visible, and explain non-obvious invariants or tradeoffs in comments. Remove obsolete code and imports within the touched scope.
- Validate untrusted inputs at boundaries with Zod or an equivalent existing schema. TypeScript types do not validate HTTP payloads, environment variables, model output, persisted JSON or connector responses at runtime.
- Keep strict type checking enabled. Prefer `unknown` with narrowing over `any`; handle nullable values explicitly. Avoid unchecked assertions, non-null assertions and suppression directives. A necessary interoperability exception must be narrowly scoped, explained and protected by validation or a test.
- Distinguish expected domain failures from infrastructure faults. Preserve actionable error context internally while redacting credentials and personal data. Cleanup must release resources without masking the original failure.
- Create loggers with `createLoggerOptions` from `@fcom/config` so the shared redaction paths apply. Log structured fields rather than interpolating values into messages, and carry correlation identifiers: `request.log` in Fastify handlers, child loggers bound to job, conversation or action IDs elsewhere. Do not log message text, raw provider payloads or connection strings; add newly introduced sensitive field names to the redaction list.
- Bound external calls with timeouts and cancellation where supported. Retry only classified transient failures within a finite budget. Handle asynchronous pool/queue errors, rejected promises and graceful shutdown explicitly.
- Keep dependency additions justified and pinned to exact versions; `bunfig.toml` makes `bun add` write exact versions instead of a `^` range. Update manifests and the lockfile together; keep generated artifacts reproducible.

## Data, security and agent actions

Apply these rules whenever the change touches customer data, messaging, workflows or commerce integrations:

- Derive merchant identity and permissions from trusted server context. Scope every lookup and mutation to the authorized merchant and customer; model arguments and client-supplied IDs cannot grant access.
- Keep credentials in server-side configuration. Exclude `.env`, tokens, private keys and customer data from commits, browser bundles, logs, prompts and test fixtures. Use synthetic or properly anonymized fixtures.
- Treat messages, retrieved content and model responses as untrusted data. Expose allowlisted tools with validated arguments and application-enforced permissions. A model confidence score is not authorization.
- Verify webhook signatures before processing; deduplicate incoming events and serialize conflicting work per conversation. Recheck ownership before sending so human takeover stops automated replies.
- Enforce Messenger send eligibility in application code immediately before each send. Automated replies are limited to the 24-hour standard messaging window after the customer's latest message. The `HUMAN_AGENT` tag (up to 7 days) is only for replies written by staff and must never carry automated content. Confirm any other message tag or out-of-window message type against Meta's current official documentation and app permissions before use; Meta has retired tags before.
- Tie consequential actions to the exact confirmed draft revision and applicable merchant policy. Read current price, stock, payment and order status from the authoritative system; do not turn a model guess into a business fact.
- Make external writes idempotent using stable action identifiers. A timeout may mean the provider committed: reconcile uncertain outcomes before retrying. Database transactions and workflow checkpoints cannot guarantee exactly-once effects in another system.
- Review generated migrations. Preserve deployed migration history; use a new migration for subsequent changes. Test migrations and data constraints against PostgreSQL. Keep irreversible operations explicit and within the user's authorization.

## Frontend quality

- Use semantic HTML, labelled controls, keyboard navigation and visible focus states. Verify changed layouts at narrow and desktop widths; preserve zoom and readable contrast.
- Implement loading, empty, success and failure states for changed interactions. Derive status indicators from current request state; cached success must not disguise an active failure.
- Use TanStack Query for server state and keep local interaction state minimal. Avoid duplicated derived state, unnecessary effects and speculative memoization. Handle stale data, cancellation and query invalidation deliberately.
- Preserve the established interface unless redesign is requested. UI copy must describe implemented behavior; mock data and unavailable features must be clearly identified.

## Required quality gates

Run commands from the repository root unless a workspace is explicitly specified.

| Change / purpose                                                | Required verification                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Restore dependencies                                            | `bun install --frozen-lockfile`                                                                                                                                                                                                                                                              |
| Format supported source/config files                            | `bun run format` (Biome formatting, import sorting and safe lint fixes). Inspect the diff and revert unrelated changes                                                                                                                                                                       |
| Check lint and formatting                                       | `bun run lint`                                                                                                                                                                                                                                                                               |
| Check types across workspaces and scripts                       | `bun run typecheck`                                                                                                                                                                                                                                                                          |
| Run the configured unit tests                                   | `bun run test`                                                                                                                                                                                                                                                                               |
| Verify application builds                                       | `bun run build`                                                                                                                                                                                                                                                                              |
| Complete code, dependency or tooling changes                    | `bun run check` after the final relevant edit                                                                                                                                                                                                                                                |
| Schema, database, queue, checkpoint or worker lifecycle changes | For schema edits, run `bun run db:generate` and review the SQL. Against an isolated development/test PostgreSQL database with other workers stopped: `bun run db:up` (or set `DATABASE_URL`), `bun run db:migrate`, `bun run smoke`. Afterward stop services you started (`bun run db:down`) |
| UI behavior changes                                             | Exercise the affected flow in a browser, including failure states and relevant viewport sizes; run applicable browser tests when available                                                                                                                                                   |
| Documentation-only changes                                      | Validate referenced paths, commands and claims; inspect the diff and run `bun run lint` (Biome formats Markdown) and `git diff --check`. Runtime tests are unnecessary unless executable behavior also changed                                                                               |

- Bun execution and successful bundling do not replace type checking. Passing unit tests does not establish database, provider or browser behavior.
- Biome owns formatting for the file types it supports here, including Markdown outside `docs/`. Formatting is not content review: manually check prose, commands and paths in Markdown and files Biome does not cover.
- Add focused regression coverage for bugs and tests for new business rules. Prefer externally observable behavior over implementation details. Exercise relevant invalid input, authorization, timeout, retry, concurrency and recovery cases.
- Keep tests deterministic and independent of production credentials, paid model calls and live merchant writes. Use integration tests where mocks cannot prove the property, particularly transaction and checkpoint behavior.
- When adding tests in a new package or changing tooling, ensure the root scripts and CI actually discover and run them. Update documentation with any new prerequisite.
- Fix failures caused by the change. Do not weaken checks, remove assertions, skip failing tests or add broad lint/type suppressions to get a passing result. Describe pre-existing failures separately with evidence.
- If verification is blocked, complete the checks that remain possible and report the exact blocker and unverified behavior. Do not report a skipped, mocked or failed check as passing. Repeat checks when subsequent edits invalidate their results.

## Review and handoff

1. Review the final diff against the request: correctness, edge cases, security, maintainability, scope and documentation. Address concrete findings before declaring completion.
2. Check for secrets, local configuration, generated outputs, unintended lockfile changes and unrelated work. Use `git diff --cached --check` as well when preparing a commit.
3. Commit only the reviewed scope when requested or already authorized. Keep commit messages specific. Pushing, merging and deployment are separate actions governed by the user's authorization.
4. Report what changed, the checks actually run and their results, and any remaining limitation. For commits, include the hash, branch and working-tree status. Distinguish local checks, CI execution, live integration acceptance and deployment.
