# Controlled Messenger test — 2026-11-02

The owner confirmed receiving a correct automatic product answer through the real
TrendMerch Page. This was a restricted test on the owner's selected conversation;
general automatic replies remain disabled.

## Observed flow

Signed Messenger delivery reached the existing inbox, the restricted worker read
the live TrendMerch catalog, and the guarded channel sent an answer. The corrected
run completed with one exact variant claim: M size, BDT 900 and observed stock 5.
Messenger returned acceptance, and the owner separately confirmed correct receipt.
These catalog facts are a test-time snapshot, not current availability guarantees.
A staff-authored reply was also accepted during the test.

The first attempt exposed a real integration mismatch: the product defines sizes
without a color axis, while the adapter required both. It safely sent a handoff
instead of inventing facts. V6 now represents an absent color axis as null and
instructs the model not to infer a color or demand one for size-only questions.
Declared-but-missing color values and unsupported axes still fail validation.
The earlier v5 manifest/results remain unchanged; v6 has a separate private
candidate manifest and no inherited development-quality pass.

## Checks, accounting and limits

- `bun run check` passed lint, workspace/script types, 180 tests and all builds.
- The full isolated PostgreSQL smoke suite passed for the controlled-test
  composition. The size-only correction additionally passed unit regression,
  application checks and a real read-only catalog request; it changes no schema.
- Five model reservations were added across the failed and corrected attempts,
  accounting for 15,097 micro-USD. No new unsettled usage was added; nineteen
  earlier unsettled reservations remain reserved in the shared ledger.
- The corrected receipt-to-persisted-send-attempt interval was 18.19 seconds.
  This excludes the subsequent channel request and customer delivery. It is one
  observation, not a passing p95 latency gate or a delivery-time measurement.
- The approved tunnel and worker stopped at 15:30 Dhaka time. The conversation
  returned to human control assigned to the owner, and temporary API activation
  was removed.

This establishes one working live product-answer round trip and owner-confirmed
receipt. It does not establish general model quality, independent held-out/human
scores, concurrent production throughput or a production release. Restart,
takeover fencing and uncertain-send recovery retain their separate synthetic
integration evidence. Raw test evidence and owner attestation remain private.

## Review follow-up

Before commit, review tightened receipt assignment to the selected merchant and
conversation, rejected absent/empty/mismatched ledgers before writable opening,
handled checked-out fence connection failures, and preserved classified primary
and cleanup failures separately. Inbox labels now avoid claiming automation is
paused while a controlled conversation is active; the selected conversation's
controls still show its actual availability.

After these fixes, `bun run check` passed 183 tests, lint, types and all builds.
All four smoke suites passed against a disposable migrated PostgreSQL database,
including unrelated-receipt isolation. Desktop and 320 CSS-pixel browser checks
verified the updated status wording. No additional live messages or model calls
were used for this review. The revised source must be captured in a new private
candidate manifest before another controlled test; the retained live-test
manifest describes the earlier source actually used for that run.
