# Fcom SaaS roadmap

Status updated: 2026-11-03. This roadmap follows the current implementation;
it does not authorize deployments, public exposure, customer sends or a larger
model budget. See the [documentation index](README.md) for evaluation/live evidence.

The first paid product can offer Messenger support and grounded catalog
assistance with staff handoff. Automated orders, payments, returns, media
understanding and persistent AI memory are later expansions, outside the released
implementation. Packaging, pricing and launch scope below still need owner decisions.

## 1. Qualify the current response candidate

- Implemented: bounded response workflow, Meta adapter, read-only catalog tools,
  durable dispatch guards and a restricted live-test command.
- Implemented in this slice: development v4 with 51 cases, exact catalog-list
  scoring and screening coverage for v7 and size-only product behavior.
- Screening completed: 27/27 mechanical matches on a frozen current candidate;
  retained transport failure and 21 unsettled attempts keep the aggregate
  incomplete. Per-language preparation p95 missed the target; see the
  [screening record](v7-screening-2026-11-02.md). Keep all historical evidence and
  uncertain usage reserved. A changed fingerprint requires new candidate evidence.
- Then complete 153 development targets, formal fluent human review and an
  independently authored held-out evaluation. The current held-out procedure
  requires an independent author/reviewer; development fixtures cannot be relabelled.
- The owner has asked to keep the independent review gate pending. It remains
  required before release; no scores or independence attestations are fabricated.
- Completion: zero critical failures, at least 95% correct decisions and 90% useful
  answers separately per language in development and held-out evaluation; verify
  cost and the agreed 15-second preparation p95 / 30-second hard deadline.
  Mechanical checks and preparation timing do not prove delivery or prose quality.

## 2. Establish a reliable merchant pilot

- Implemented: durable per-merchant runtime credit admission in PostgreSQL.
  An operator installs an immutable ceiling; only the call allowance can rise,
  through an audited change. Halt is permanent. Unsettled attempts keep their
  full reservation, identical settlement replays are safe, and a conflicting
  settlement halts that merchant. Merchants start with no allowance. There is
  no environment bypass. The worker does not consult this ledger, so automatic
  replies stay disabled. This is not subscription billing or the synthetic
  SQLite experiment ledger.
- Decide and implement real-message, response-evidence and checkpoint retention,
  deletion and access policies before general real-customer model processing.
- Compose merchant-bound model, catalog and channel dependencies only after the
  evidence gates pass. Preserve staff takeover and uncertain-send reconciliation.
- Exercise restart, correction, revoked access, changed catalog facts, deadlines,
  send eligibility and emergency stop at that composed boundary.
- Completion: an explicitly authorized pilot verifies Page receipt separately
  from provider acceptance, with tracked quality, latency, handoffs and cost.

## 3. Make setup reusable across merchants

- Implemented: owner-only team listing and staff-access removal in the API and
  dashboard, with protected owners, pagination, confirmation and failure recovery.
  PostgreSQL acceptance covers concurrent removal, current role checks and
  preservation of access to other merchants. Accounts can come from signup,
  the operator command or an owner-issued invitation.
  Mobile visual acceptance needs corrected viewport captures; the owner chose to
  leave browser verification pending on 2026-11-03. See [verification](testing.md).
- Implemented: owner-issued staff invitations. The owner receives a one-time
  token, valid for 72 hours, and delivers it privately. A new person chooses a
  password; an existing account proves its current password and gains staff
  access without a password change.
  An invitation is not proof of control of the email.
- Implemented: password reset and email verification for an existing account.
  Links expire after one hour, do not sign the person in, and are sent only when
  email delivery is configured. The local transport writes private outbox files;
  the owner-selected Resend HTTPS API is implemented for provider delivery. Production
  credentials, sender-domain setup and actual inbox delivery remain owner gates.
  Recovery now revokes prior sessions; account links work independently of the
  current sign-in state and malformed links have a recovery path. Synthetic API
  and rendered component regressions cover the review fixes; browser acceptance
  remains pending. See [verification](testing.md).
- Implemented: email-backed signup and verified-account workspace creation using
  the existing auth and membership model. New accounts get no session or merchant
  access until they sign in and create a workspace. Creation atomically assigns
  the owner, records an idempotent request and enforces per-account admission.
  PostgreSQL smoke checks cover concurrency, isolation, current verification and
  replay after removed access. No Page, catalog or credit allowance is granted.
  Rendered UI checks pass; browser and actual Resend delivery acceptance remain pending.
- Replace operator-only Page binding and single-Page environment composition with
  merchant-scoped connections and protected server-side credentials. Add reconnect,
  disconnect, revoked-token handling and connection health.
- Add catalog connection configuration/validation and merchant-specific supported
  policies without making the platform depend on TrendMerch.
- Verify current Meta production-access requirements before broader onboarding.
- Completion: two unrelated merchants can onboard, operate and disconnect without
  database commands, cross-merchant access or server environment edits per shop.

## 4. Add paid subscriptions

- Decide plans, included usage, trial rules, currency/payment provider, cancellation
  and exhausted-quota behavior before implementing billing.
- Add validated, idempotent payment lifecycle processing, subscription entitlements,
  usage metering and explicit per-merchant spending limits.
- Show current plan, usage, payment state and cancellation in the dashboard.
- Completion: sandbox lifecycle checks cover activation, duplicate events, failed
  payment, cancellation and quota boundaries; supported staff behavior during
  automation suspension is explicitly defined and tested.

## 5. Operate the service in production

- Implemented: exact-address trusted proxies for the sign-in rate limit. Leave
  `TRUSTED_PROXIES` unset and forwarded client addresses are ignored. At most
  four addresses are accepted; ranges, wildcards and hop counts are rejected.
  Forwarded host and protocol stay untrusted. This does not deploy the service.
- Add a stable HTTPS application/webhook deployment, repeatable migrations,
  release/rollback procedure and worker supervision.
- Establish backups and verified restores, payload-free monitoring/alerts, incident
  recovery, queue/receipt lag and capacity/load evidence.
- Complete remaining mobile/long-history browser acceptance and repeatable tests.
- Provide merchant automation settings, handoff notifications, usage reporting,
  operator support tools and an appropriate audit trail.
- Complete privacy/support documentation, data export/deletion and account closure.
- Completion: a merchant can subscribe and operate independently, and the team can
  detect failures, stop automation, restore service/data and support that merchant.

## Later commerce expansion

Order writes need a separate contract and acceptance plan: customer linking,
exact confirmed quote revision, authoritative stock/reservation rules, staff
approval, narrow credentials and idempotency/reconciliation. The known IMS
quote-to-checkout repricing gap must be resolved atomically before claiming that
an order honors the customer's accepted price. No order capability is implied
by the existing read-only catalog adapter.
