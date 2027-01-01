# Nostro reconciliation platform: design

Status: agreed before coding. Changes made while building are listed in [section 12](#12-decisions-changed-while-building).

## 1. Problem

A bank holds accounts at other banks (nostro accounts) to pay and receive money abroad. Every day it must check its own ledger against the statement each correspondent bank sends. Anything that doesn't agree is a **break**: a missing payment, a fee nobody booked, a duplicate, a wrong amount, a date that's off. Unexplained breaks are operational and financial risk, and shorter settlement cycles leave less time to clear them.

This system finds the breaks, says why each one happened, suggests a fix, and lets a *second person* approve that fix before a correcting entry is posted.

## 2. Requirements

### Functional

| # | Requirement |
|---|---|
| F1 | Upload a ledger or statement CSV. The same file twice has no extra effect. |
| F2 | Match ledger entries to statement lines with ordered rules. Every match records its rule. |
| F3 | Raise a typed break, with a cause and a deadline, for everything left over. |
| F4 | Suggest a fix for every break. |
| F5 | Maker-checker: the person who proposes a fix can never approve it. |
| F6 | Post approved fixes as **new** double-entry corrections. Never edit or delete an entry. |
| F7 | Keep an append-only audit trail of who did what, when and why. |
| F8 | Live break counts, ageing, and alerts for breaks near their deadline. |
| F9 | Prove each account: `statement − ledger = sum of open breaks`, with nothing unexplained. |

### Non-functional

| Quality | Target | How it is checked |
|---|---|---|
| Correctness | No float money. No entry matched twice. Unexplained difference is 0. | Constraints, tests, proof endpoint |
| Safe retries | Any upload or job can run twice with the same result | Integration tests |
| Throughput | 1,000,000 rows reconciled in minutes, faster with more workers | Benchmark, 1 vs 4 workers |
| Latency | p95 under 200 ms for reads under load | k6 |
| Availability | Losing one API or worker process loses no work | 2 API replicas, outbox, queue retries |
| Security | Roles, short-lived tokens, rate limits, hashed passwords | Tests |

### Out of scope

Real bank connections or customer data, sending queries to other banks, currency conversion, and (for now) the ISO 20022 camt.053 format. The parser sits behind one function so camt.053 can be added beside CSV.

### Rough sizing (estimates, not measurements)

A mid-size bank with 200 nostro accounts and 5,000 payments per account per day makes 1M ledger rows and about 1M statement lines a day. At roughly 150 bytes a row plus indexes that is near 0.5 GB a day, or 15 GB a month, so tables are partitioned by month. The load is a morning burst (statements land overnight) and not a steady stream, which is why ingest is queued.

## 3. High-level design

```mermaid
flowchart LR
  U[Analyst / Approver / Admin] -->|HTTPS| LB[Load balancer<br/>Caddy: TLS, least-conn, health checks]
  LB --> A1[API replica 1]
  LB --> A2[API replica 2]

  A1 & A2 -->|users, breaks, fixes, audit| PG[(PostgreSQL<br/>monthly partitions)]
  A1 & A2 -->|cached stats, rate limits| R[(Redis)]
  A1 & A2 -->|raw file| FS[(File store)]

  PG -->|outbox rows| RELAY[Outbox relay]
  RELAY --> Q1[[ingest queue]]
  RELAY --> Q2[[reconcile queue<br/>1 job per account]]
  Q1 --> W[Workers x N]
  Q2 --> W
  W -->|COPY rows, matches, breaks| PG
  W --> FS
  W -->|retries used up| DLQ[[dead-letter queue]]
  T[Scheduler] -->|every minute| W
```

The API and the worker are one codebase and one image, started with different commands. That keeps a small team's deploy simple while each still scales on its own.

### Flow of a statement

```mermaid
sequenceDiagram
  participant C as Analyst
  participant API
  participant DB as PostgreSQL
  participant Q as Redis queue
  participant W as Worker
  C->>API: POST /files (CSV)
  API->>API: stream to disk, SHA-256 on the way
  API->>DB: one transaction: file row + outbox event
  API-->>C: 202 file id (200 if the hash is known)
  DB-->>Q: relay publishes the event
  Q->>W: ingest job
  W->>DB: one transaction: COPY rows + one reconcile event per account
  Q->>W: reconcile job (account)
  W->>DB: lock account, match, write matches + breaks in one transaction
  C->>API: GET /accounts/:id/breaks
```

## 4. Main design choices

| Choice | Picked | Why, and what was given up |
|---|---|---|
| Database | PostgreSQL | Matches, breaks and postings must commit together, and constraints do real work here. A document store would push those rules into code. |
| Queue | BullMQ on Redis | Retries, backoff and delayed jobs without a second system to run. Kafka fits better when many consumers must replay the same stream; there is one consumer here. |
| Getting work onto the queue | Transactional outbox | Writing to the database and then to Redis can lose the job if the process dies between them. The event is saved in the same transaction and relayed after. Delivery is at least once, so jobs must be safe to repeat. |
| Unit of work | One job per account | Accounts never match against each other, so they run in parallel. Not per *day*: a payment booked Friday and settled Monday would be cut in half. |
| Same account, two workers | Row lock per account (its `coverage` rows), plus a unique constraint on matched items | The lock avoids wasted work. The constraint guarantees safety even if the lock is wrong. |
| Money | `BIGINT` minor units, `BigInt`/safe integers in code | Floats can't hold 0.10 exactly. JPY has 0 decimals and KWD has 3, so each currency carries its exponent. |
| Corrections | Append-only double entry | A posted entry is a record of what happened. Triggers block UPDATE and DELETE. |
| Cache | Cache-aside with a version key | Counters that are incremented drift after a crash. Recomputing from the database and caching can't drift. |
| Load balancer | Caddy | Balances, health-checks and gets TLS certificates by itself. On AWS at larger scale this becomes an ALB. |

## 5. Matching

Rules run per account, in order. A row used by one rule isn't used again.

| Order | Rule | Matches when | Result |
|---|---|---|---|
| 1 | `EXACT` | same reference, amount, date | matched |
| 2 | `DATE_TOLERANCE` | same reference and amount, date within 2 days | matched |
| 3 | `ONE_TO_MANY` | one ledger entry = sum of 2 or 3 lines with its reference | matched |
| 4 | `FEE_TOLERANCE` | same reference and date, statement lower by at most the account's fee cap | matched **and** a fee break for the difference |
| 5 | `PARTIAL_REFERENCE` | statement reference is a cut-off form of the ledger's, same amount, date within 2 days, only one candidate on each side | matched |
| 6 | none | | break |

**Why split before fee:** a split adds up to exactly zero, a fee is only "close enough". Stronger evidence goes first, otherwise a payment split into a large and a tiny part would be booked as a fee.

**References** are compared after removing case, spaces and punctuation, because banks reformat them.

**Coverage:** a ledger entry is only "missing" once the statement covers its date. Each file moves a per-account `through_date`; later rows wait and are not breaks.

### Breaks and suggested fixes

| Break | Found when | Suggested fix | Contra account |
|---|---|---|---|
| `UNRECORDED_FEE` | rule 4 | post the fee | `FEE_EXPENSE` |
| `WRONG_AMOUNT` | same reference, different amount | post the difference | `SUSPENSE` |
| `DUPLICATE` | extra line equal to one already matched | post it as a claim on the bank | `CLAIMS_RECEIVABLE` |
| `UNEXPECTED` | statement line the ledger doesn't know | post to unapplied cash | `UNAPPLIED_CASH` |
| `DATE_SHIFT` | same reference and amount, more than 2 days apart | accept the match | none |
| `MISSING_PAYMENT` | ledger entry not on the statement | draft a query to the bank | none |

### Break lifecycle

```mermaid
stateDiagram-v2
  [*] --> OPEN
  OPEN --> FIX_PROPOSED: maker proposes
  FIX_PROPOSED --> OPEN: checker rejects
  FIX_PROPOSED --> APPROVED: a different person approves
  APPROVED --> CLOSED: entries posted / match accepted / payment arrives
  APPROVED --> FIX_PROPOSED: bank answered the query
  OPEN --> CLOSED: late item arrives and matches
  FIX_PROPOSED --> CLOSED: late item arrives and matches
```

An approved *query* stays `APPROVED`: the money is still missing, so it must not look closed. It closes when the payment turns up and matches.

## 6. Database schema

```mermaid
erDiagram
  accounts ||--o{ ledger_entries : has
  accounts ||--o{ statement_lines : has
  accounts ||--o{ breaks : has
  files ||--o{ ledger_entries : loaded
  files ||--o{ statement_lines : loaded
  matches ||--|{ match_items : groups
  breaks ||--o{ fixes : "fixed by"
  fixes ||--o{ postings : "posts (sums to 0)"
  users ||--o{ fixes : "proposes / decides"
```

| Table | Purpose | Rule enforced by the database |
|---|---|---|
| `users` | people and roles | unique email, role check |
| `accounts` | nostro account, currency, tolerances | unique code |
| `files` | each upload | **unique (kind, SHA-256)** |
| `ledger_entries` | our records, partitioned by month of value date | trigger blocks update/delete |
| `statement_lines` | the bank's lines, partitioned the same way | trigger blocks update/delete |
| `coverage` | how far each side of an account is loaded | primary key (account, side) |
| `matches`, `match_items` | what matched what, by which rule | **primary key (side, item)**: nothing matches twice |
| `breaks` | type, state, difference, deadline | unique `dedupe_key`: reruns can't raise it twice |
| `fixes` | suggestion, maker, checker, decision | **check: maker ≠ checker**; one pending fix per break |
| `postings` | both legs of each correction | deferred trigger: legs sum to 0 |
| `audit_log` | every action | trigger blocks update/delete |
| `outbox` | events waiting for the queue | written in the same transaction as the change |
| `alerts` | deadline and dead-letter alerts | unique per subject |

Main indexes: `(account_id, value_date)` on both entry tables, `(account_id, state, id)` and `(state, deadline)` on breaks, and a partial index on unsent outbox rows.

## 7. API

JSON over HTTPS. All routes except login and health need `Authorization: Bearer <JWT>`.

| Method and path | Role | Purpose |
|---|---|---|
| `POST /auth/login` | public | get a token |
| `GET /auth/demo` | public | the demo password, if this is a public demo |
| `GET /auth/me` | any | who am I |
| `GET, POST /users` | admin | manage users |
| `GET /accounts`, `POST /accounts` | any / admin | nostro accounts |
| `GET /accounts/:id/proof` | any | ledger vs statement vs breaks |
| `POST /files?kind=ledger\|statement` | analyst, admin | upload (202 new, 200 already known) |
| `GET /files`, `GET /files/:id` | any | status |
| `GET /accounts/:id/breaks`, `GET /breaks` | any | filter by state, type, age; cursor paging |
| `GET /breaks/:id` | any | break, items, fixes, audit trail |
| `POST /breaks/:id/fix` | analyst | propose a fix |
| `GET /fixes?state=PROPOSED` | any | approval queue |
| `POST /fixes/:id/approve`, `/reject` | approver, not the maker | decide |
| `GET /stats` | any | cached live counts |
| `GET /alerts` | any | deadline and dead-letter alerts |
| `GET /ops/queues`, `GET /ops/dead-letter`, `POST /ops/dead-letter/:id/retry` | admin | failed jobs |
| `GET /health/live`, `/health/ready`, `/metrics` | internal | probes, Prometheus |

Errors are `{ "error": { "code", "message" } }`: 400 invalid, 401 no token, 403 wrong role or own proposal, 404, 409 wrong state, 413 too big, 429 slow down.

Paging uses a cursor (`id < last seen`) and not `OFFSET`, which gets slower on every page.

### Website

React and TypeScript, built by Vite and served by the API itself, so there is one address, one certificate and no cross-origin setup. Its pages live behind a `#`, so they never collide with API paths. The token stays in `sessionStorage` and goes when the tab closes. A content policy blocks scripts from anywhere else.

Every picture is an original 3D scene, built and rendered from code with Blender ([web/art](../web/art)). Red means one thing throughout: something needs a person.

On a public demo, `DEMO_PASSWORD` turns on one-click sign-in as the sample analyst or approver. It is off unless set.

## 8. Scaling

| Part | Now | When it isn't enough |
|---|---|---|
| **Load balancer** | Caddy over 2 stateless API replicas | ALB over an ECS service that scales on CPU |
| **API** | no session state, so add replicas | same |
| **Queue** | separate ingest and reconcile queues, so one huge file can't block matching | scale workers on queue depth |
| **Workers** | add processes; one job per account | a single giant account is the limit: split it by reference hash |
| **Cache** | Redis cache-aside for stats, short TTL, version bump on change, one recompute at a time per process | same pattern for other hot reads |
| **Database** | monthly partitions, COPY for loads, set-based writes, pooled connections | read replica for reports, PgBouncer, then shard by account |
| **File store** | shared volume | S3 with presigned uploads, so files skip the API |

## 9. Failure handling

| Failure | What happens |
|---|---|
| Same file uploaded twice, or two uploads at once | unique hash: one row, second caller gets the first file |
| API dies after saving a file | the outbox row was saved too, so the relay still queues it |
| Worker dies mid-job | the transaction rolls back; once its lock runs out (15 s), another worker takes the job |
| Job runs twice | same result: matched items are skipped, breaks are upserted by key |
| Job keeps failing | 5 tries with exponential backoff, then dead-letter queue and an alert |
| Bad row in a file | the whole file is rejected with the row number; no partial load, no pointless retry |
| Redis down | stats read from the database, rate limiting lets requests through, outbox keeps the jobs |
| PostgreSQL down | readiness fails, so the load balancer stops sending traffic |

## 10. Security

Passwords are hashed with scrypt. Tokens last one hour. Roles are checked on every route, and maker ≠ checker is checked in code *and* by a database constraint. Per-user token buckets live in Redis so the limit holds across replicas; login has a stricter one per address. Input is validated with zod and all SQL is parameterised. `/metrics` is not exposed through the load balancer.

## 11. Phase plan

| Phase | Branch | Contents |
|---|---|---|
| 1 | `phase-1-design` | this document |
| 2 | `phase-2-foundation` | scaffold, CI, schema, auth, upload → queue → parse working end to end |
| 3 | `phase-3-matching` | data generator with answer key, matching engine, breaks, accuracy test |
| 4 | `phase-4-workflow` | fixes, maker-checker, postings, audit, stats cache, alerts, dead-letter queue |
| 5 | `phase-5-compose-loadtest` | Docker Compose with load balancer, benchmarks, k6, `RESULTS.md` |
| 6 | `phase-6-aws` | CloudFormation for EC2, README, demo |
| 7 | later | frontend, once the design reference arrives |

### Measuring accuracy

The generator plants known breaks and writes an answer key. The evaluator joins what the system found to that key and reports caught, wrongly typed, missed and false alarms. Rules written for the same break types they are tested on will score well, so there is also a **hard set** with overlapping problems (a fee *and* a late date, a cut-off reference *and* a wrong amount). Both are reported.

## 12. Decisions changed while building

| Was | Now | Why |
|---|---|---|
| File hash unique overall | Unique per kind | On a day with no breaks, the ledger and statement files can be identical. A test caught the second one being refused. |
| Advisory lock per account | `SELECT ... FOR UPDATE` on the account's `coverage` rows | Loading a file already writes those rows, so one lock now covers loading, matching and approving. |
| Foreign keys on the bulk tables | The same rule checked once per statement by triggers, and parents that can't be deleted | Row-by-row checks took over 80% of load time. Loading became 5.7 times faster. |
| Match ids from a sequence | The id of the ledger entry being settled | Every match has exactly one, so the sequence was wasted work. |
| Read every unmatched row on each run | Skip everything before `open_since` | Old months stay closed, so PostgreSQL can skip their partitions. |
