# Pilot operations

Local setup is in the [README](../README.md). Self-service account and workspace
creation is available when email delivery is configured. The CLI commands below
remain operator tools.

## Staff accounts

An operator can provision pilot accounts using `bun run staff:provision`. Create a private JSON file outside the repository, with permissions `0600`, using an editor rather than placing the password in shell arguments or history:

```json
{
  "name": "Pilot Owner",
  "email": "owner@example.com",
  "password": "replace-with-a-unique-password",
  "merchantName": "Pilot Shop"
}
```

Pass the file on standard input:

```sh
bun run staff:provision < /absolute/path/to/private-staff.json
```

The command returns user and merchant IDs. It creates the merchant, owner membership, user and hashed password in one PostgreSQL transaction. To add a **new staff account** to an existing merchant, replace `merchantName` with `merchantId`. Existing email addresses are rejected; the command does not change passwords or attach existing users. Passwords must contain 12–128 characters. Delete the private file after provisioning and deliver credentials through an appropriate private channel. Email is an operator-assigned or invitation-bound login identifier. It is not
proof of ownership until the person opens a verification link. Password reset
and verification links are sent only when `AUTH_EMAIL_OUTBOX=outbox` (local
private files) or Resend is configured. Otherwise registration and those
routes answer that email delivery is not configured. A reset or verification
link expires after one hour and does not sign
the person in by itself.

Password recovery consumes the single-use reset token, changes the password and
revokes every existing session for that account in the same transaction. Other
accounts retain their sessions. Account links open even if a staff session is
already present; verification offers **Continue to workspace** on success or
failure and an explicit retry on failure. Returning from a link clears cached
merchant/verification data and rechecks the session. Invalid or malformed links
show a recoverable error instead of preventing the workspace from loading.

Owners can open **Team** in the dashboard, load additional members and choose
**Remove access**, then **Confirm removal**, for staff. Cancellation restores
keyboard focus. Owner accounts cannot be removed through this flow; role changes
and ownership transfer are not implemented. Failed reads disable removal even if
cached members remain visible. A failed/uncertain removal can be retried safely.
Switching between Inbox and Team preserves the mounted inbox's session state.

The owner-only API is `GET /api/merchants/:merchantId/team`, with an optional
`cursor` and up to 50 members per page, and
`DELETE /api/merchants/:merchantId/team/:userId`, with an exact Origin and no body
or query arguments. Each operation checks current owner membership in application
code. Removal is transactional and idempotent; it removes only that merchant's
staff membership, retaining the account, other memberships and conversation
history/assignments. Current access/send gates reject later unauthorized work.
An already-started provider request cannot be recalled; owners can take over
conversations left assigned to removed staff. These endpoints are not public account provisioning.

An owner can create a staff invitation from **Team**. The API returns a token
once; the dashboard shows it once and does not email it. Share it through a
private channel. It expires after 72 hours. Revoking it, or creating another
after it expires, invalidates it. Accepting it at the sign-in screen creates a
staff account with the invited email and a password the person chooses, or, when
that email already has an account, checks that account’s current password and
adds this merchant. It does not change an existing password, grant owner access,
or prove control of the inbox address.
Someone who already belongs to the merchant cannot be invited again. A waiting
invitation for the same email has to be revoked before a replacement token is
issued. Acceptance is limited to five attempts a minute per client address.

## Merchant signup and email delivery

For local development, set `AUTH_EMAIL_OUTBOX=outbox`; messages are private JSON
files in `.local/auth-email/` (directory `0700`, files `0600`). Read a link privately
and open it in the browser. Never publish, commit or log these files.

For Resend delivery, leave `AUTH_EMAIL_OUTBOX` unset and set both `RESEND_API_KEY`
and `AUTH_EMAIL_FROM` in private server configuration (local `.env` or deployment
secrets). Never put the key in a `VITE_*` variable, a command argument, a commit or
chat. Verify a domain in the [Resend dashboard](https://resend.com/docs/dashboard/domains/introduction)
and use a sender address on that domain, such as `accounts@your-domain.example`.
Create an API key with sending permission, restricted to that domain where
appropriate; see [API keys](https://resend.com/docs/dashboard/api-keys/introduction).
Restart the API after configuring it; this enables signup and account emails.

The adapter uses Bun's native fetch with the [Resend send-email API](https://resend.com/docs/api-reference/emails/send-email),
a fixed HTTPS endpoint and an eight-second timeout covering the request and
receipt body. Exact mail replays use a hashed [idempotency key](https://resend.com/docs/dashboard/emails/idempotency-keys),
which Resend retains for 24 hours. There are no automatic retries or a durable mail
queue. Partial configuration, simultaneous Resend/outbox configuration and the old
`AUTH_SMTP_*` settings fail startup. A failed delivery is logged using sanitized
application codes and HTTP status; raw provider responses and credentials are
omitted. A user can sign in and request another verification link or request
another reset. Provider acceptance does not prove inbox delivery. Real delivery,
sender-domain setup and provider limits still need acceptance with your account;
no real email was sent during local verification.

At sign in, choose **Create an account**, open the verification email and then
sign in. Registration returns the same success response for existing and new
addresses and creates no session or merchant membership. Existing accounts can
sign in and request verification; provisioning and invitations retain their
existing access rules. Passwords contain 12–128 characters.

A verified account can choose **Create workspace**. `POST /api/merchants` accepts
only `{ "actionId": "UUID", "name": "Business name" }`. The server reads current
email verification from PostgreSQL, atomically creates the merchant and owner
membership, and records the request. Keep the same action ID and name after an
uncertain response; the dashboard does this while the form remains open. A reused
ID with a changed name is rejected. Replays recheck ownership and do not restore
removed access. Up to five new workspaces per account per minute are admitted;
replays do not spend that quota. Registration is limited to five attempts per
client address per minute. New workspaces have no connected Page, catalog or AI
credit budget. Page connection still uses the operator flow below.

## Runtime credit

Automatic replies remain disabled. The worker does not consult this ledger.
Merchants have no allowance until an operator installs one. Installation does
not call a model or send a message. The ceiling cannot be raised, lowered or
replaced. Only the call allowance can increase, and a halt is permanent.
Unsettled reservations keep their full estimate. This command cannot settle or
delete them. It is not subscription billing and it is not the SQLite experiment
ledger.

Create a private JSON file outside the repository, mode `0600`, and pass it on
standard input. Delete the file afterward. Use a short non-sensitive `reason`.

```json
{
  "operation": "install",
  "merchantId": "existing-merchant-uuid",
  "ceilingMicroUsd": 1000000,
  "nonTokenReserveMicroUsd": 50000,
  "maxCalls": 100,
  "reason": "Authorized pilot ceiling"
}
```

`ceilingMicroUsd` is an integer number of millionths of a US dollar and must be
at least 1. `nonTokenReserveMicroUsd` must be lower; that buffer cannot be
spent on model attempts. `maxCalls` must be from 1 to 1,000,000,000. Repeating
the same install is unchanged. A different ceiling, buffer or call allowance
conflicts and changes nothing.

```sh
bun run runtime:budget < /absolute/path/to/private-runtime-budget.json
```

Change `operation` to `snapshot` and supply only `merchantId` to read totals.
Change it to `halt` with `merchantId` and `reason` to refuse new reservations.
To raise the call allowance, use `raise-call-allowance` with `expectedMaxCalls`,
a larger `maxCalls` and `reason`. A halted merchant cannot be amended. The
command prints status JSON and does not print the reason. Failure exits non-zero.

Sign in at the dashboard. Accounts with several memberships can select their merchant; accounts without membership see a no-access state. `/api/session` exposes only the staff display identity and current memberships. `/api/merchants/:merchantId` checks the authenticated user's current membership on every request; unknown and unauthorized merchants both return 404. Staff replies and handback require the current assignee; owners can take over another assignee's conversation. Each mutation rechecks current membership and its role/control policy.

Better Auth uses PostgreSQL sessions and HttpOnly, SameSite cookies (Secure with HTTPS). Cookie session caching is disabled so expired/revoked sessions are checked against the database. Authentication POST requests require the exact configured Origin. Sign-in is limited to five attempts per minute per client address, with counters persisted in PostgreSQL. Leave `TRUSTED_PROXIES` unset and `X-Forwarded-For` is ignored. To run behind a reverse proxy, set that variable to the proxy's exact connecting addresses, at most four, with no ranges or wildcards. Only a connection from one of those addresses can supply the client hop. The nearest address that is not itself listed is the client; an invalid hop is ignored. `X-Forwarded-Host` and `X-Forwarded-Proto` stay untrusted. Session lifetimes are one day. The API exposes only sign-in/sign-out from Better Auth's HTTP surface.

## Facebook Page connection

Local development works without Meta credentials: leave all Messenger variables unset and the webhook routes are disabled. Partial webhook configuration fails startup. Tests use synthetic messages and mocked Graph responses, with no Meta account or token required.

When the pilot app is ready:

1. In server-side configuration, set `META_APP_ID`, `META_APP_SECRET` and a random `META_WEBHOOK_VERIFY_TOKEN` of at least 32 characters. Restart the API. Never put these in `VITE_*` variables or browser code.
2. Expose the API behind HTTPS. Configure the Messenger webhook callback as `https://YOUR_API_HOST/api/webhooks/messenger`, with that same verification token. Localhost alone is not reachable by Meta. Configure the Page subscription for `messages` in the Meta app setup.
3. Set `META_PAGE_ID`, `META_PAGE_ACCESS_TOKEN` and `META_GRAPH_VERSION` in the operator's environment. Choose the explicit version supported by the app (format `vN.0`); this project does not guess a version. Verify the required Page permissions and production-access requirements in the current [Messenger setup documentation](https://developers.facebook.com/docs/messenger-platform/get-started/) and app dashboard.
4. Save the existing merchant and owner IDs returned by `staff:provision` in a local JSON file:

```json
{
  "merchantId": "existing-merchant-uuid",
  "ownerUserId": "existing-owner-user-id"
}
```

```sh
bun run page:connect < /absolute/path/to/page-binding.json
```

The command reads the Page identity and app subscription from Graph, verifies that this app subscribes to `messages`, then binds the Page to that merchant. It does not create a Meta subscription, send messages or store the access token in PostgreSQL. Re-running it refreshes the verified name/time; moving a Page to another merchant or app is rejected. The account named in the input must already be an owner of that merchant. This is an operator command with database access, not self-service onboarding.

5. Start the worker, send a message from an eligible test account to the Page, and check its appearance in the staff inbox. Complete this live acceptance before claiming the Page is operational. A successful setup check is a point-in-time identity/subscription check; it does not prove production permissions, future token validity or webhook reachability. Direct Meta documentation was rate-limited during local implementation; the configured Graph version and actual app permissions still need live verification.
