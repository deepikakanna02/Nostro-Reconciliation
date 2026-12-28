# Results

Every number here was measured on 28 December 2026 with the scripts in this repository.

**Machine:** one 4-core, 16 GB Linux VM. The API, workers, PostgreSQL, Redis, load balancer *and* the load generator shared it, all in Docker. Dedicated servers would behave differently, and a small EC2 instance will be slower. **None of these numbers were measured on AWS.**

**Data:** made up by the project's own generator.

## 1. Breaks caught vs breaks planted

100,000 payments per dataset, about 5% with something planted, 5 datasets per row (seeds 1 to 5).

| Dataset | Planted breaks | Caught | Right type | Missed | False alarms |
|---|---|---|---|---|---|
| Standard | 16,586 | 16,586 (100%) | 16,298 (**98.26%**, range 98.12 to 98.50) | 0 | 0 |
| Hard (overlapping problems) | 19,659 | 19,659 (100%) | 11,976 (**60.92%**, range 60.49 to 61.14) | 0 | 0 |

Differences the rules should settle without a person (split payments, dates up to 2 days off, cut-off references): 8,271 of 8,271 on standard data, 5,178 of 5,185 on hard data.

*Caught* means the payment was flagged. *Right type* means it was also named correctly. *False alarm* means a break on a payment that had nothing planted.

**What goes wrong**

| Planted | Reported as | Why |
|---|---|---|
| Wrong amount (288 of 3,104 standard) | Unrecorded fee | The bank's amount was slightly lower, within the fee cap. From the data alone this looks exactly like a fee. |
| Fee *and* late date (hard, all) | Wrong amount | The fee rule needs the same date. |
| Fee above the account's cap (hard, all) | Wrong amount | By design: a large deduction should get a closer look. |
| Cut reference *and* wrong amount (hard, all) | Missing + unexpected | Nothing safe is left to pair them by. |
| Split payment *and* fee (hard, 1,793 of 1,865) | Wrong amount + unexpected | The parts no longer add up. |

**What this shows:** no difference goes unnoticed, and most are explained correctly. **What it doesn't:** accuracy on real bank data. The standard set plants the problems the rules were written for, so a high score is expected there. The hard set is the more honest guide to messy data. Catching 100% is also partly by construction, because anything unmatched becomes a break. The harder claims are zero false alarms and the right type.

## 2. Account proof

After reconciling 1,001,501 rows, `statement − ledger − open breaks` was exactly 0 on **200 of 200 accounts**. It was still 0 on all 200 after every break had gone through approval.

## 3. Throughput: 1,001,501 rows, 200 accounts

Three fresh runs each. One matching job at a time per worker. Median (range).

| | 1 worker | 4 workers |
|---|---|---|
| Load both files | 8.4 s (8.1 to 8.7) | 7.4 s (7.3 to 7.8) |
| Match everything | 22.3 s (21.1 to 23.0) | 7.9 s (7.6 to 8.0) |
| Rows matched per second | 44,874 | 127,288 |
| Upload to last break | 31.2 s (29.6 to 32.3) | **15.9 s** (15.5 to 16.3) |

Four workers matched **2.8 times** faster than one. It isn't 4 times because PostgreSQL shares the same 4 cores. Loading doesn't speed up because each file is one job.

### What made it fast

The first working version took about 97 s from the first upload to the last break with 1 worker (one run). Profiling a 200,000-row load showed where the time went:

| Change | Load | Match |
|---|---|---|
| Before | 7.4 s | 8.6 s |
| Ledger id as match id, larger COPY writes, no parallel query helpers | 6.7 s | 7.4 s |
| Foreign keys checked once per statement, not once per row | **1.2 s** | **3.6 s** |

The rule those foreign keys enforced is still enforced, by [set-based triggers](../migrations/004_faster_writes.sql), and tested.

## 4. API under load

k6, through the load balancer to 2 API replicas, with the 1M-row dataset loaded and 16,513 open breaks. 30 seconds each. The per-user rate limit was raised for the test. No request failed in any run.

| Test | Requests/s | Median | p95 | p99 |
|---|---|---|---|---|
| Mixed reads, fixed 200 requests/s | 199 | 3.5 ms | **6.1 ms** | 14.7 ms |
| Mixed reads, 50 users with no pause | **1,106** | 40.5 ms | 84.4 ms | 107.2 ms |
| `/stats` only, 50 users, cache on | 1,670 | 28.3 ms | 45.3 ms | 55.8 ms |
| `/stats` only, 50 users, cache off | 119 | 408.7 ms | 581.9 ms | 635.9 ms |

The Redis cache gave `/stats` **14 times** the throughput. With 50 users and no pause, the machine is full and most of the latency is queueing.

### Approvals

20 users proposing and approving a fix for all 16,513 breaks. 33,026 writes, none failed.

| Order | Fixes/s | Approve median | Approve p95 |
|---|---|---|---|
| Shuffled across accounts (13,513 breaks) | 251 | 43.2 ms | 178.9 ms |
| Grouped, so users queue on the same account (3,000 breaks) | 172 | 110.5 ms | 190.5 ms |

- 13,446 of 16,513 breaks (**81.4%**) closed with the suggested fix. The other 3,067 are missing payments, which correctly stay open until the money arrives.
- 24,928 posting legs were written and they sum to exactly 0.

A script did the approving. This shows the workflow holds up, not that a person would agree with 81% of the suggestions.

## 5. Failure drills

| Drill | Result |
|---|---|
| Kill one of two API replicas during 200 requests/s, restart it 8 s later | **0 of 6,003** requests failed. Slowest took 265 ms. |
| Kill one of two workers partway through 1M rows | The other finished everything: same 489,959 matches and 16,513 breaks, all accounts proven |
| Redis unavailable | Reads still served from the database (automated test) |
| 8 identical uploads at once; 4 approvals of one fix at once | 1 file stored; 1 correction posted (automated tests) |

Each drill was run once by hand, apart from the automated tests.

## Repeat it

```bash
npm run generate -- --payments 500000 --accounts 200 --out data/million     # needs SEED_ACCOUNTS=200, MAX_UPLOAD_MB=200
npm run bench -- --url http://localhost --dir data/million --password <admin password>
docker compose run --rm -v "$PWD/data/million:/answers:ro" worker node dist/cli/score.js --answers /answers/answers.csv
k6 run -e URL=http://localhost -e PASSWORD=<demo password> -e MODE=steady -e RATE=200 load/api.js     # or MODE=max, MODE=stats
k6 run -e URL=http://localhost -e PASSWORD=<demo password> -e BREAKS=16513 load/workflow.js
```

The accuracy table uses `--payments 100000 --seed 1` to `5`, with and without `--hard`.
