import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

export const registry = new Registry();
collectDefaultMetrics({ register: registry });

export const httpDuration = new Histogram({
  name: 'http_request_duration_seconds', help: 'API request time', labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.5, 1, 2, 5], registers: [registry],
});
export const jobDuration = new Histogram({
  name: 'job_duration_seconds', help: 'Queue job time', labelNames: ['queue', 'result'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 15, 60, 300], registers: [registry],
});
export const rowsProcessed = new Counter({
  name: 'rows_processed_total', help: 'Rows ingested or reconciled', labelNames: ['stage'] as const, registers: [registry],
});
export const cacheReads = new Counter({
  name: 'stats_cache_reads_total', help: 'Stats cache lookups', labelNames: ['result'] as const, registers: [registry],
});
export const alertsRaised = new Counter({
  name: 'alerts_raised_total', help: 'Alerts raised', labelNames: ['kind'] as const, registers: [registry],
});
export const deadJobs = new Counter({
  name: 'dead_letter_jobs_total', help: 'Jobs that used up their retries', labelNames: ['queue'] as const, registers: [registry],
});
export const openBreaks = new Gauge({ name: 'open_breaks', help: 'Breaks not closed', registers: [registry] });
export const overdueBreaks = new Gauge({ name: 'overdue_breaks', help: 'Breaks past their deadline', registers: [registry] });
