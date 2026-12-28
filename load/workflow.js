// k6 write test: an analyst proposes a fix for every open break and an approver approves it.
//   k6 run -e URL=http://localhost:8080 -e PASSWORD=<demo password> load/workflow.js
import { check } from 'k6';
import http from 'k6/http';
import exec from 'k6/execution';

const URL = __ENV.URL || 'http://localhost:8080';
const BREAKS = Number(__ENV.BREAKS || 1000);

export const options = {
  setupTimeout: '60s',
  scenarios: { workflow: { executor: 'shared-iterations', vus: Number(__ENV.VUS || 20), iterations: BREAKS, maxDuration: '5m' } },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    http_req_failed: ['rate<0.001'],
    'http_req_duration{name:propose}': ['p(95)<500'],
    'http_req_duration{name:approve}': ['p(95)<500'],
  },
};

const json = { 'Content-Type': 'application/json' };
const login = (email) => ({
  headers: { ...json, Authorization: `Bearer ${http.post(`${URL}/auth/login`, JSON.stringify({ email, password: __ENV.PASSWORD }), { headers: json }).json('token')}` },
});

export function setup() {
  const analyst = login('analyst@nostro.example');
  const ids = [];
  let cursor = null;
  do {
    const page = http.get(`${URL}/breaks?state=OPEN&limit=200${cursor ? `&cursor=${cursor}` : ''}`, analyst).json();
    ids.push(...page.items.map((b) => b.id));
    cursor = page.nextCursor;
  } while (cursor && ids.length < BREAKS);
  // The list is grouped by account, and approvals on one account wait for each other.
  // Shuffled is the normal case. ORDER=grouped is the worst case, with everyone on the same account.
  if (__ENV.ORDER !== 'grouped') ids.sort(() => Math.random() - 0.5);
  return { analyst, approver: login('approver@nostro.example'), ids };
}

export default function (d) {
  const id = d.ids[exec.scenario.iterationInTest];
  if (!id) return;
  const fix = http.post(`${URL}/breaks/${id}/fix`, '{}', { ...d.analyst, tags: { name: 'propose' } });
  if (!check(fix, { proposed: (r) => r.status === 201 })) return;
  const done = http.post(`${URL}/fixes/${fix.json('id')}/approve`, '{}', { ...d.approver, tags: { name: 'approve' } });
  check(done, { approved: (r) => r.status === 200 });
}
