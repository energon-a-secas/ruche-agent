#!/usr/bin/env bash
# Adapter: a stand-in that runs no model. Deterministic and offline, for tests and for checking the
# wiring of ruche watch --exec or join.sh before a real runtime is plugged in. It needs nothing but
# a shell: no Node, no network.
#
# It follows the adapter contract (worker-contract.md, "Adapters"): the item JSON on stdin, one
# finding as JSON on stdout. The finding says plainly that no model ran, and its text depends only
# on how many bytes of item it was given.
#
# It is not a dry run: behind ruche watch or join.sh a real item is claimed and this finding is
# really submitted to the queue's owner. Use it on a queue of your own.
#
# Settings, all optional:
#   STUB_SLEEP      seconds to pretend to work (0)
#   STUB_FAIL       1: exit 1 without a finding, as a runtime that broke would
#   STUB_SPENT_USD  a number: report it as the run's cost, as a runtime that reports cost would
#   STUB_PIDFILE    a file to write this process id to, so a test can see the stub was stopped
set -u
bytes=$(wc -c | tr -d ' ')
[ -n "${STUB_PIDFILE:-}" ] && printf '%s\n' "$$" > "$STUB_PIDFILE"

napping=""
stop() {
  [ -n "$napping" ] && kill "$napping" 2>/dev/null
  exit 143
}
trap stop TERM INT
sleep "${STUB_SLEEP:-0}" &
napping=$!
wait "$napping"
napping=""

spent=""
case "${STUB_SPENT_USD:-}" in
  "") ;;
  *[!0-9.]* | *.*.* | .* | *.) echo "stub: STUB_SPENT_USD must be a number such as 0.01" >&2; exit 2 ;;
  *) spent=$(printf '"spent":{"usd":%s}' "$STUB_SPENT_USD") ;;
esac

if [ "${STUB_FAIL:-}" = 1 ]; then
  echo "stub: asked to fail (STUB_FAIL=1)" >&2
  [ -n "$spent" ] && printf '{%s}\n' "$spent"
  exit 1
fi

printf '{"outcome":"partial","summary":"Stub finding: no model ran. The stub adapter read %s bytes of item JSON.","body":"This finding was produced by docs/examples/loop/adapters/stub.sh, not by a model. It exists to test the wiring between a Ruche queue and a worker.","evidence":[{"label":"Ruche agent skill","url":"https://api.ruche.neorgon.org/v1/skill.md"}]%s}\n' \
  "$bytes" "${spent:+,$spent}"
