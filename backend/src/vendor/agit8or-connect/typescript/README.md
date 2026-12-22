# @agit8or/connect (TypeScript reference SDK)

> Draft. Not yet independently security-reviewed. Do not describe or deploy it as production secure.

Sign / verify / token / webhook functions of the Agit8or Connect protocol
`agit8or-connect/1` (see [`../docs/PROTOCOL.md`](../docs/PROTOCOL.md)), written with
`node:crypto` only — no npm dependencies. The source uses erasable TypeScript
syntax only, so Node 22.18+ runs it directly (type stripping); a project can also
compile it with its normal `tsc` build.

Run `npm pack` to produce an installable ESM tarball. The prepack script uses Node's built-in
TypeScript stripping and rewrites local imports for JavaScript execution. Run `node build.mjs`
before importing the package root directly in a source checkout. The typed source accompanies the JS.

    npm test            # = node --test test/*.test.ts

The tests verify the shared vectors in [`../test-vectors/`](../test-vectors/),
the same files the Python SDK verifies. Passing them is the interop proof. Set
`AGIT8OR_CONNECT_VECTORS=/path/to/test-vectors` to run against another copy.

Protocol revision 1.1 ([`../docs/QUICK_CONNECT_SPECIFICATION.md`](../docs/QUICK_CONNECT_SPECIFICATION.md),
optional Quick Connect extensions) is in the same file, after the v1 functions:
`buildInvitation` / `verifyInvitation`, `buildAccept` / `verifyAccept`,
`buildExchange` / `verifyExchange`, `qcTranscriptHash` / `qcSas`,
`negotiateExtensions` / `checkNoDowngrade`, `normalizeNet` / `checkNet`,
`checkBase` / `checkRedirectUri`, `buildProbeResponse` /
`validateProbeResponse`. `test/qc.test.ts` verifies `test-vectors/qc-*.json`.

## Host integration

Use `discover(transport, base)` with a configured `GuardedTransport` and an approved destination.
Set `maxResponseBytes` to 262144 for discovery. The parser validates known endpoints against the
discovery origin. Use `parseDiscoveryDocument` for an already fetched document and
`advertisedExtensions` for Quick Connect negotiation.

For a named resource request, resolve the peer address with trusted proxy settings. Evaluate
`SourcePolicy` for the route and claimed connection first. Return the same 403 on every refusal
and keep the reason internal. After authentication, call `checkSourceBinding` with the proven connection
ID. Check active state, revocation time and current connection scopes, then call
`authorizeTenant(resolver, connectionId, remoteTenantId, scope, tokenScopes)` and use only its
`localTenant`. The host supplies a synchronous resolver and refreshes grants for each request.

Run `db.migrate()` on a `SqliteDatabase` before using `SqliteSourcePolicyStore` or `SqliteEventQueue`.
Use `previewSourceChange` before edits, enforce second approval when requested and call
`checkSourceRollback` before restoring rules with an increased version. Pass the previous version
to `put` (null for creation). The TypeScript check conservatively flags dropped denies and extended
allow lifetimes. Apply these checks consistently at the host when sharing a database across SDKs.

Persist `Circuit` and `Health` per connection. Use Unix seconds. Serialize probe decisions, schedule
retries at `nextAttemptAt` and report every probe result to `ReconnectPolicy`. A blocked circuit needs
administrator intervention and retesting through `transition`. The host owns timers and recovery of
interrupted probes.

The outbox provides at-least-once delivery. Use a unique worker ID per claim, finish within the lease,
and deduplicate event IDs on receipt. Recheck active grants before sending. Call `markDelivered` on success
or `recordFailure` with `reached: false` for an unreachable peer. Audit manual requeues, which retain
the original ID. Cancel pending rows on revocation and gate new enqueues in the host.
See [host tests](test/host.test.ts) and the [shared database test](../conformance/test_60_shared_sqlite.py).

## Audit records and checkpoints

Use a dedicated installation audit key. Store identifiers, operation names and outcomes only.
Redaction is a fallback for common secret fields and token formats. Keep raw requests, customer
content and error bodies out of the log.

```ts
const log = new SqliteAuditLog(db);
log.append({ op: 'connection.approved', connection_id: 'c1' });
const anchor = log.checkpoint(auditPrivateKey, issuer);
const bundle = auditExport(log.entries(), anchor.jws, auditPublicKey, issuer);
```

Save each signed checkpoint outside the writer's control. Keep its public key and issuer alongside
the independently retained checkpoint. Checkpoints are unique per sequence. For incremental
exports, read entries after the retained sequence and pass the verified prior head as the fifth
argument to `auditExport`. Read through the checkpoint sequence exactly, paging in batches of at
most 100,000 rows. When writes continue during export, exclude later entries. Verify the expected
start and end sequences as well as the bundle before accepting a specific reporting period.

## PostgreSQL

Use a host-managed pool with the `pg` connection interface. The SDK has no driver dependency.
Run migrations once during deployment with a role that can create tables and indexes.

```ts
const db = new PostgresDatabase(pool);
await db.migrate();
const replay = new PostgresReplayStore(db);
const { clientId, claims } = await replay.authenticateResourceRequest(requestOptions);
```

| Store | Host usage |
|---|---|
| PostgresReplayStore | Await `authenticateResourceRequest`, `verifyClientAssertion` or `verifyDpopProof`. These methods perform verification and the atomic reservation. |
| PostgresRateLimitStore | Use `AsyncRateLimiter` for sliding windows and 429 responses. |
| PostgresActionApprovalStore | Use `AsyncActionApprovals` with a host-provided kill switch, authenticated administrator identity and reauthentication time. |
| PostgresSourcePolicyStore | Await `get` and `put`. Supply null on creation and the previous version on update. |
| PostgresDestinationStore | Await `get`, `put` and `block`. Supply null on creation. Pass the store directly to `GuardedTransport`. Each request awaits a fresh lookup within its total deadline. |
| PostgresAuditLog | Same methods as SqliteAuditLog. Await each call. PostgreSQL serializes appends across both SDKs. |
| PostgresEventQueue | Same methods as SqliteEventQueue. Await each call. Concurrent workers skip leased or locked rows, so completion order can differ from queue order. |

These stores are asynchronous. Keep them out of synchronous SDK interfaces such as
`ReplayStore`, `RateLimiter` and `ActionApprovals`.
Await the database decision before performing an action. Refuse on storage failures.
Use the standard READ COMMITTED isolation level for shared audit writers.

The integration test uses a disposable database and creates and drops a random schema.
Install the host's `pg` driver, Python dependencies from `requirements/postgres.txt`, and set
`AGIT8OR_CONNECT_TEST_POSTGRES_DSN` before running `node --test test/postgres.integration.ts`.

### Asynchronous host policy

```ts
const limiter = new AsyncRateLimiter(new PostgresRateLimitStore(db));
await limiter.check('api.connection', connectionId);
const transport = new GuardedTransport(new PostgresDestinationStore(db), connectionId);
const actions = new AsyncActionApprovals(new PostgresActionApprovalStore(db), { killSwitch });
```

Use trusted server-side identities and timestamps. Await `actions.request(input)` to store a proposal.
In a separate authenticated admin request, await `actions.decide(id, true, admin)`. The operator
cannot approve their own proposal. Check current scopes, connection state and tenant grants again
at execution time. Await `actions.consume(id, action)` before dispatching the exact approved action.
A stop during consumption can spend the approval while preventing dispatch. Obtain a fresh approval
after recovery. The callback must return a synchronous boolean.

### PostgreSQL baseline

Run `node test/postgres.load.ts` from the TypeScript directory using the same disposable database
setup as the integration test. Eight concurrent clients on one host each reserve a unique replay
key and check a shared rate bucket per cycle. Every tenth cycle includes an audit append.
The script verifies all totals and the audit chain, reports cycle throughput and p50/p95/p99 latency,
then drops the generated schema. Set `AGIT8OR_CONNECT_LOAD_SECONDS` from 1 to 600 (default 15).
Shared CI hardware varies. Use these numbers for regression investigation only.
