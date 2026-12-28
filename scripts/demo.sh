#!/usr/bin/env bash
# Walks one break from detection to closure through the API, on a stack that is already running with data.
#   URL=http://localhost PASSWORD=<demo password> ./scripts/demo.sh
set -euo pipefail
URL=${URL:-http://localhost}
say() { printf '\n\033[1;36m# %s\033[0m\n' "$*"; sleep "${PAUSE:-0}"; }
show() { node -e 'const d = JSON.parse(require("fs").readFileSync(0)); const f = new Function("d", "return " + process.argv[1]); const r = f(d); Array.isArray(r) ? console.table(r) : console.log(r)' "$1"; sleep "${PAUSE:-0}"; }
pluck() { node -e 'const d = JSON.parse(require("fs").readFileSync(0)); process.stdout.write(String(new Function("d", "return " + process.argv[1])(d)))' "$1"; }
login() { curl -fsS "$URL/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$1@nostro.example\",\"password\":\"$PASSWORD\"}" | pluck 'd.token'; }
api() { local who=$1 method=$2 path=$3; shift 3; curl -sS -X "$method" "$URL$path" -H "Authorization: Bearer $who" -H 'Content-Type: application/json' "$@"; }

analyst=$(login analyst); approver=$(login approver)

say "Breaks found, by type"
api "$analyst" GET /stats | show 'Object.entries(Object.groupBy(d.by_type, (t) => t.type)).map(([type, x]) => ({ type, breaks: x.reduce((n, t) => n + t.count, 0) }))'

say "One of them: the bank took a fee our ledger doesn't show"
id=$(api "$analyst" GET '/breaks?type=UNRECORDED_FEE&state=OPEN&limit=1' | pluck 'd.items[0].id')
api "$analyst" GET "/breaks/$id" | show '`${d.account}  ${d.reference}\nledger ${d.ledger.amount_minor}, statement ${d.statement.amount_minor}, difference ${d.diff_minor} (minor units of ${d.currency})\nSuggested: ${d.suggested_fix.narrative}`'
account=$(api "$analyst" GET "/breaks/$id" | pluck 'd.account_id')
before=$(api "$analyst" GET "/accounts/$account/proof" | pluck 'd.open_breaks')

say "The analyst proposes the fix, then tries to approve it too"
fix=$(api "$analyst" POST "/breaks/$id/fix" -d '{"note":"Matches the tariff"}' | pluck 'd.id')
api "$analyst" POST "/fixes/$fix/approve" -d '{}' | show '`${d.error.code}: ${d.error.message}`'

say "A different person approves it"
api "$approver" POST "/fixes/$fix/approve" -d '{"reason":"Agreed"}' | show '`fix ${d.state}, break ${d.break_state}`'

say "The audit trail"
api "$analyst" GET "/breaks/$id" | show 'd.audit.map((a) => ({ actor: a.actor, action: a.action }))'

say "The account still proves: every cent of difference is an open break"
api "$analyst" GET "/accounts/$account/proof" | show "\`\${d.code}: difference \${d.difference_minor}, open breaks \${d.breaks_minor}, unexplained \${d.unexplained_minor}. Open breaks: $before before, \${d.open_breaks} now\`"
