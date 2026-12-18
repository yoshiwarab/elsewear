#!/usr/bin/env bash
# Runs the eval (eval/run.ts) with provider keys resolved for you.
#   bun run eval -- --replay <dir> [--filter x] [--out dir]   recorded fixtures, no key, no spend
#   bun run eval -- [--filter x] [--out dir]                  live run, paid provider calls
# Key: FAL_KEY (the only provider eval/run.ts drives) from the environment if set, otherwise 1Password via `op run --env-file .env.tpl`
# using the service account in ~/.config/1password/service-account.env.
set -euo pipefail
cd "$(dirname "$0")/.."

# `bun run eval -- --flag` can hand the separator through; eval/run.ts rejects unknown positionals.
if [[ "${1:-}" == "--" ]]; then shift; fi

usage() {
  sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'
  echo
  echo "Flags (eval/run.ts): --out <dir> --filter <ids> --replay <dir> --live-verify --no-tier2 --no-record"
  echo "  --gate --baseline <results.json> --min-recall <n> --max-first-ready-ms <n> --max-avg-cost <n>"
  echo "  --tolerance <n> --taxonomy <path> --concurrency <n>"
}

replay=0 live_verify=0
for arg in "$@"; do
  case "$arg" in
    -h|--help) usage; exit 0 ;;
    --replay|--replay=*) replay=1 ;;
    --live-verify) live_verify=1 ;;
  esac
done

run=(bun --preload ./eval/register.ts eval/run.ts "$@")

# Replay without --live-verify makes no provider calls; neither does a run whose key is already in the environment.
if [[ $replay == 1 && $live_verify == 0 ]] || [[ -n "${FAL_KEY:-}" ]]; then
  exec "${run[@]}"
fi

sa_env="$HOME/.config/1password/service-account.env"
if [[ -f "$sa_env" && -f .env.tpl ]] && command -v op >/dev/null; then
  set -a
  # shellcheck disable=SC1090
  source "$sa_env"
  set +a
  exec op run --env-file .env.tpl -- "${run[@]}"
fi

cat >&2 <<'MSG'
No provider key for a live eval run. Either:
  - export FAL_KEY=... and rerun (the eval drives fal.ai only),
  - install the `op` CLI with ~/.config/1password/service-account.env and .env.tpl present, or
  - replay recorded fixtures with no key and no spend: bun run eval -- --replay <dir>
MSG
exit 1
