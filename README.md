# Nostro Reconciliation Platform

**Live demo:** not deployed yet. The [AWS deploy](#deploy-to-aws) is one command, and this line will become the link.

[![CI](https://github.com/deepikakanna02/Nostro-Reconciliation/actions/workflows/ci.yml/badge.svg)](https://github.com/deepikakanna02/Nostro-Reconciliation/actions/workflows/ci.yml)

A bank keeps accounts at other banks (nostro accounts) and must check every day that its own ledger agrees with their statements. This platform does the check, explains every difference, suggests a fix, and makes a second person approve it before a correcting entry is posted.

![One break, from detection to closure](docs/demo.gif)

*Recorded from a real run of [`scripts/demo.sh`](scripts/demo.sh) against the API.*

## Measured results

| | Result |
|---|---|
| Breaks caught | **16,586 of 16,586** planted, 0 false alarms, over 5 datasets of 100,000 payments |
| Named correctly | **98.3%** on standard data, **60.9%** on a hard set with overlapping problems |
| Accounts proven | **200 of 200** with nothing unexplained, before and after approvals |
| 1,001,501 rows, upload to last break | **15.9 s** with 4 workers, 31.2 s with 1 |
| API reads | p95 **6.1 ms** at 200 requests/s; ceiling about 1,100 requests/s, no errors |
| Redis cache on `/stats` | 119 to 1,670 requests/s (**14 times**) |
| API replica killed under load | **0 of 6,003** requests failed |

All data is made up by a generator that plants known breaks and keeps an answer key. The numbers come from one 4-core machine that ran the app, the database and the load generator together. [RESULTS.md](docs/RESULTS.md) has the method and what each number does and doesn't show.

## How it works

```mermaid
flowchart LR
  U[Analyst / Approver / Admin] -->|HTTPS| LB[Caddy load balancer]
  LB --> A1[API 1] & A2[API 2]
  A1 & A2 -->|transactions + outbox| PG[(PostgreSQL<br/>monthly partitions)]
  A1 & A2 -->|cached stats, rate limits| R[(Redis)]
  A1 & A2 -->|raw files| FS[(File store)]
  PG --> RELAY[Outbox relay] --> Q[[BullMQ queues<br/>ingest, reconcile]]
  Q --> W[Workers x N]
  FS --> W
  W -->|COPY, matches, breaks| PG
  W -->|out of retries| DLQ[[Dead-letter queue]]
```

1. **Upload** a ledger or statement CSV. It is stored once, by content hash.
2. **Load.** A worker streams it into PostgreSQL in one transaction. One bad row rejects the whole file.
3. **Match** each account in its own job: exact, date tolerance, split payments, fee tolerance, cut-off references.
4. **Raise breaks** for the rest: missing, unexpected, duplicate, fee, wrong amount, date shift.
5. **Fix** with maker-checker approval. Approved fixes post balanced double entries and never edit old ones.
6. **Prove** each account: statement minus ledger must equal the open breaks, to the cent.

## System design in this project

| Concept | Where |
|---|---|
| Load balancing, failover | [Caddy](deploy/Caddyfile) over two stateless API replicas, with health checks |
| Message queue, backpressure, dead-letter queue | [BullMQ workers](src/worker/runtime.ts) with retries and exponential backoff |
| Transactional outbox | [outbox.ts](src/lib/outbox.ts): no job is lost between the database and the queue |
| Idempotency | file hash, one match per item, breaks keyed by the item they are about |
| Caching | [cache.ts](src/lib/cache.ts): cache-aside, versioned keys, one recompute at a time |
| Partitioning | [monthly tables](migrations/001_foundation.sql), and one job per account |
| Concurrency control | row lock per account, with unique constraints behind it |
| Rate limiting | [token bucket](src/api/rate-limit.ts) in Redis, shared by all replicas |
| Financial integrity | integer money, append-only tables, [postings that must sum to zero](migrations/003_workflow.sql) |
| Access control and audit | JWT roles, maker ≠ checker in code and in a database constraint, append-only audit log |
| Observability | Prometheus metrics, structured logs, health checks, deadline alerts |
| Infrastructure as code | [CloudFormation](deploy/aws.yml): VPC, EC2, IAM, security group, recovery alarm |

The reasoning behind each choice, and what was given up, is in the [design document](docs/DESIGN.md).

## Run it

You need Docker, and Node 22 for the data generator.

```bash
git clone https://github.com/deepikakanna02/Nostro-Reconciliation.git && cd Nostro-Reconciliation
cp .env.example .env            # then change the secrets
docker compose up -d --build --wait proxy worker
npm ci

# Make data with planted breaks, load it, and score the result against the answer key
npm run generate -- --payments 20000 --out data/demo
npm run bench -- --url http://localhost --dir data/demo --password <SEED_ADMIN_PASSWORD>
docker compose run --rm -v "$PWD/data/demo:/answers:ro" worker node dist/cli/score.js --answers /answers/answers.csv

# Follow one break from detection to closure
PASSWORD=<SEED_DEMO_PASSWORD> ./scripts/demo.sh
```

Users: `admin@`, `analyst@` and `approver@nostro.example`. The API is listed in the [design document](docs/DESIGN.md#7-api).

### Website

It is part of the image, so the steps above already serve it at `http://localhost`. To work on it with live reload, run the API and then `cd web && npm ci && npm run dev`.

### Tests

```bash
docker run -d -p 55432:5432 -e POSTGRES_USER=nostro -e POSTGRES_PASSWORD=nostro postgres:16-alpine
docker run -d -p 56379:6379 redis:7-alpine
npm test                 # 86 tests against real PostgreSQL and Redis
./scripts/smoke.sh       # the full stack in containers, scored against the answer key
```

### Load tests

```bash
k6 run -e URL=http://localhost -e PASSWORD=<demo password> -e MODE=steady load/api.js
k6 run -e URL=http://localhost -e PASSWORD=<demo password> load/workflow.js
```

Raise `RATE_LIMIT_PER_MINUTE` in `.env` first, or the rate limiter will do its job.

## Deploy to AWS

Open [AWS CloudShell](https://console.aws.amazon.com/cloudshell), which is already signed in to your account, and run:

```bash
git clone https://github.com/deepikakanna02/Nostro-Reconciliation.git
./Nostro-Reconciliation/deploy/aws.sh
```

It creates a VPC, one `t3.small` instance with an encrypted disk, a fixed address and an HTTPS certificate, loads demo data, and prints the link. There is no SSH port; Session Manager is used instead. This costs money while it runs. `./Nostro-Reconciliation/deploy/aws.sh delete` removes everything.

One instance is a deliberate choice for a demo: it is cheap and shows the whole stack. The [scaling section](docs/DESIGN.md#8-scaling) covers the move to ECS, RDS, ElastiCache and an ALB.

## Not built yet

- camt.053 (the ISO 20022 statement format)
