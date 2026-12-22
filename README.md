# Fcom · Messenger sales inbox

Fcom helps Facebook sellers in Bangladesh answer product questions and pass order
requests to staff. A shopper can ask “M size ache? Price koto?” in Banglish, see
a Bangla answer based on catalog data, and continue in the same thread with a
person.

**Staff messaging is implemented. Automatic replies are experimental and disabled
by default.** The demo uses a scripted conversation. It never contacts Messenger,
calls a model or places an order.

![Sample Messenger handoff with a Bangla reply, catalog price and stock, and an order request waiting for staff](docs/demo.png)

## Try the demo

From the repository root with Bun 1.3.12 or newer, run these commands.

```sh
bun install --frozen-lockfile
bun run dev:web
```

Open [the demo](http://127.0.0.1:5173/demo), select **Ask to place an order**,
then **Take over**. Type a sample reply to see the staff view. The draft stays
in the browser. No database, account or API key is required.

## How a message moves through Fcom

1. **Receive.** The Fastify API verifies the signature against the raw webhook
   body and saves the message in PostgreSQL before acknowledging it. Duplicate
   deliveries for the same Page are ignored.
2. **Process.** A Bun worker processes pending messages per conversation. The
   React inbox shows incoming messages and outgoing attempts on one timeline.
   Owners can invite staff and revoke access to their workspace.
3. **Reply.** Staff can take over a conversation, reply and explicitly hand it
   back. Before sending, the application checks ownership and the 24-hour reply
   window. If Messenger may have accepted a request before a timeout, the
   attempt stays unresolved until [reconciliation](docs/response-workflow-runtime.md).

The experimental [response runner](packages/agent/src/response/runner.ts) uses
a read-only catalog adapter for product facts. The offline suite exercises
Bangla, Banglish and English conversations. Human review, independent held-out
evaluation and latency targets remain open. See the
[evaluation results](docs/README.md#current-evaluation-boundary) and
[release gate](packages/inbox/src/release.ts). A separate
[controlled test](docs/messenger-test.md) is limited to one conversation.

Orders, payments, returns, media interpretation and historical Messenger imports
are outside the current scope.

## Run the full workspace

Stop the demo server first. Use Bun 1.3.12 (the CI version) and Docker Compose
with a running Docker daemon. On a fresh checkout, run the following commands.

```sh
bun install --frozen-lockfile
cp .env.example .env
openssl rand -base64 32
```

Set `AUTH_SECRET` in `.env` to the generated value. To try signup without an
email provider, uncomment `AUTH_EMAIL_OUTBOX=outbox`. Then start the services.

```sh
bun run db:up
bun run db:migrate
bun run dev
```

- Homepage: http://localhost:5173
- Sample sales demo: http://localhost:5173/demo
- Staff workspace: http://localhost:5173/workspace
- API liveness: http://127.0.0.1:3001/health/live
- API database readiness: http://127.0.0.1:3001/health/ready

Open the dashboard at the exact `APP_ORIGIN` in `.env` (default
`http://localhost:5173`, without a trailing slash). Loopback HTML navigation on the
same port redirects there; authentication requests still require that exact origin.
Use HTTPS outside local development. The Vite proxy forwards `/health` and `/api`
to the API; change `API_PROXY_TARGET` when changing the API port.
When serving the web build, route `/demo` and `/workspace` to the web
`index.html` so direct links work.

Use `bun run dev:api`, `bun run dev:worker`, or `bun run dev:web` to start one app.
`bun run db:down` stops PostgreSQL and preserves its named volume. An existing
local database can be used by setting `DATABASE_URL` instead of running Compose.
Local development works without Meta credentials; partial Messenger configuration
fails startup. With the outbox enabled, register in the staff workspace and open
the verification link from the newest file in `.local/auth-email/`. Keep these
files private. Alternatively, [provision a staff account](docs/pilot-operations.md).
New workspaces start without a Page connection, catalog connection or AI credit
allowance.

## Repository map

| Path                 | Responsibility                                                                        |
| -------------------- | ------------------------------------------------------------------------------------- |
| `apps/api`           | Fastify sessions, merchant access, inbox/control routes and signed webhooks           |
| `apps/worker`        | Durable receipt processing and response recovery behind the release gate              |
| `apps/web`           | React demo, staff sign-in, team management and conversation timeline                  |
| `packages/agent`     | Bounded response runner, model/catalog adapters, evaluation and checkpoint diagnostic |
| `packages/config`    | Validated server configuration, log redaction and safe error diagnostics              |
| `packages/inbox`     | Page binding, conversation persistence/control and guarded sending                    |
| `packages/contracts` | Shared runtime schemas and types                                                      |
| `packages/db`        | PostgreSQL/Drizzle schema, migrations and diagnostic queue helpers                    |
| `scripts`            | Operator commands, evaluation runners and integration smoke checks                    |

Internal packages export TypeScript source for Bun and Vite. Backend builds keep
workspace imports external and require their dependencies at runtime. Type
checking runs separately from execution and bundling.

## Verification and documentation

```sh
bun run check        # Lint, workspace/script types, unit tests and application builds
bun run eval:offline # Scripted synthetic response cases; no model credits or Page access
bun run smoke        # Isolated migrated PostgreSQL only, with other workers stopped
```

Ordinary tests and smoke checks use synthetic data and providers. Credit-backed
model evaluation requires explicit opt-in and a private budget configuration.
See [verification](docs/testing.md) for individual suites, prerequisites and
manual browser acceptance, and [pilot operations](docs/pilot-operations.md) for
staff provisioning, authentication behavior and Page connection.
