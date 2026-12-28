// k6 load test. Run it against data that is already loaded:
//   k6 run -e URL=http://localhost:8080 -e PASSWORD=<demo password> -e MODE=steady|max|stats load/api.js
import { check } from 'k6';
import http from 'k6/http';

const URL = __ENV.URL || 'http://localhost:8080';
const DURATION = __ENV.DURATION || '30s';
const MODE = __ENV.MODE || 'steady';

const scenario = {
  // A fixed arrival rate shows latency at a known load.
  steady: { executor: 'constant-arrival-rate', rate: Number(__ENV.RATE || 200), timeUnit: '1s', duration: DURATION, preAllocatedVUs: 100, maxVUs: 400 },
  // Everyone asks again as soon as they get an answer. This shows the ceiling.
  max: { executor: 'constant-vus', vus: Number(__ENV.VUS || 50), duration: DURATION },
  stats: { executor: 'constant-vus', vus: Number(__ENV.VUS || 50), duration: DURATION, exec: 'stats' },
}[MODE];

export const options = {
  scenarios: { [MODE]: scenario },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
  thresholds: { http_req_failed: ['rate<0.001'], http_req_duration: ['p(95)<200'] },
};

export function setup() {
  const login = http.post(`${URL}/auth/login`, JSON.stringify({ email: 'analyst@nostro.example', password: __ENV.PASSWORD }), {
    headers: { 'Content-Type': 'application/json' },
  });
  const params = { headers: { Authorization: `Bearer ${login.json('token')}` } };
  const breaks = http.get(`${URL}/breaks?limit=200`, params).json('items');
  const accounts = http.get(`${URL}/accounts`, params).json('items');
  return { params, breaks: breaks.map((b) => b.id), accounts: accounts.map((a) => a.id) };
}

const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];
const get = (path, name, params) => check(http.get(URL + path, { ...params, tags: { name } }), { 'status 200': (r) => r.status === 200 });

export default function (d) {
  const roll = Math.random();
  if (roll < 0.3) get('/stats', 'GET /stats', d.params);
  else if (roll < 0.55) get('/breaks?state=OPEN&limit=50', 'GET /breaks', d.params);
  else if (roll < 0.8) get(`/accounts/${pick(d.accounts)}/breaks?limit=50`, 'GET /accounts/:id/breaks', d.params);
  else get(`/breaks/${pick(d.breaks)}`, 'GET /breaks/:id', d.params);
}

export function stats(d) { get('/stats', 'GET /stats', d.params); }
