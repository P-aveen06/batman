#!/bin/sh
set -eu

workspace=
result=
alias=
while [ "$#" -gt 0 ]; do
    case "$1" in
        -C) workspace=$2; shift 2 ;;
        --result-file) result=$2; shift 2 ;;
        --session-id) alias=$2; shift 2 ;;
        *) shift ;;
    esac
done
[ -n "$workspace" ] && [ -n "$result" ] && [ -n "$alias" ]
case "$result" in /*) ;; *) result="$(pwd)/$result" ;; esac
cd "$workspace"

# The sentinel keeps command substitution from discarding trailing newlines.
brief=$(cat; printf .)
brief=${brief%.}
if [ "${FAKE_TIRION_EXPECT_BRIEF+x}" = x ]; then
    [ "$brief" = "$FAKE_TIRION_EXPECT_BRIEF" ]
fi

mode=${FAKE_TIRION_MODE:-success}
if [ "$mode" = sleep ]; then
    # The descendant ignores TERM and holds no pipes; the leader exits on TERM.
    trap 'exit 143' TERM
    (
        trap '' TERM
        printf 'ready\n' > "$result.ready"
        exec sleep 300
    ) </dev/null >/dev/null 2>&1 &
    printf '%s\n' "$!" > "$result.child"
    wait "$!"
    exit 0
fi
if [ "$mode" = linger ]; then
    # Closes by itself after a moment, however it is signalled.
    sleep 0.5
    exit 0
fi

# stdout is a JSONL event stream, as `tirion --format jsonl` writes it. The result itself is only in the result file.
printf '{"type":"stream_header","format":"jsonl","session_id":"%s"}\n' "$alias"
if [ "$mode" = big-output ]; then
    # Longer than the harness keeps, so its stdout is dropped and no event survives.
    head -c 9000000 /dev/zero | tr '\0' x
    printf '\n'
fi
printf 'fake Tirion plain line that is not JSON\n'
printf '%s\n' '{"type":"tool_call_started","tool":"fixture","message":"fake Tirion started"}'
printf '%s\n' '["not","an","event","object"]'
for tool in ${FAKE_TIRION_TOOLS:-}; do
    printf '{"type":"tool_call_completed","data":{"tool_name":"%s","status":"completed"}}\n' "$tool"
done
printf 'fake Tirion stderr\n' >&2
if [ "${FAKE_TIRION_EMIT_SECRETS:-0}" = 1 ]; then
    printf '%s\n' '{"type":"tool_call_started","tool":"fixture","message":"stdout fake-token-harness-42 fake-token-sonar-42"}'
    printf 'stderr fake-token-github-42 fake-token-env-42 Authorization: Bearer dummy-value\n' >&2
fi
printf '{"type":"tool_call_started","tool":"fixture","message":"env=%s,%s,%s,%s,%s,%s"}\n' "${HARNESS_TOKEN-unset}" \
    "${GITHUB_TOKEN-unset}" "${SONAR_TOKEN-unset}" "${OPENCODE_API_KEY-unset}" "${GH_TOKEN-unset}" "${NIGHTSHIFT_GIT_TOKEN-unset}"
# A failure mode shows its cause in the stream first, as Tirion's own events: a type and its data.
case "$mode" in
    limit) printf '%s\n' '{"type":"error","data":{"message":"usage limit reached for the fixture account"}}' ;;
    outage) printf '%s\n' '{"type":"provider_retry","data":{"step":"fixture","origin":"main","phase":"attempt","outcome":"retrying","attempt":1,"reason":"idle_timeout","delay_ms":182,"stalled_ms":71619}}' ;;
esac
if [ "$mode" = hold ]; then
    # The events above are already written. Tirion goes on only when the test creates the release file.
    while [ ! -e "$result.release" ]; do sleep 0.05; done
fi

classification=success
status=completed
exit_code=0
stop_reason=null
case "$mode" in
    fail|incomplete-zero) classification=incomplete; status=incomplete; [ "$mode" != fail ] || exit_code=1 ;;
    limit) classification=incomplete; status=incomplete; exit_code=1; stop_reason='"usage_limit"' ;;
    outage) classification=incomplete; status=incomplete; exit_code=1 ;;
    success-nonzero) exit_code=7 ;;
    timed-out) classification=timed_out; status=timed_out; exit_code=124 ;;
    invalid) printf '{"bad":"fake-token-harness-42"' > "$result"; exit 0 ;;
    missing) exit 0 ;;
    success|big-output|hold) ;;
    *) exit 2 ;;
esac

# The cost is reported only when a test asks for it, so the usage of the other tests stays as it is.
usd=
if [ -n "${FAKE_TIRION_USD_MICROS:-}" ]; then usd=", \"estimated_usd_micros\": $FAKE_TIRION_USD_MICROS"; fi

if [ "$classification" = success ] && [ "$exit_code" -eq 0 ]; then
    # Leave a normal workspace file for the caller to stage; the fixture never invokes Git.
    stem=${result##*/}
    printf 'built by %s\n' "$alias" > "fake-tirion-${stem%.json}.txt"
fi

cat > "$result" <<EOF
{
    "exit_code": $exit_code,
    "exit_classification": "$classification",
    "outcome": {"status": "$status"},
    "final_text": "Fake Tirion finished",
    "usage": {
        "turn": {"input_tokens": 14, "output_tokens": 4, "cached_input_tokens": 2, "reasoning_output_tokens": 1},
        "session": {"input_tokens": 30, "output_tokens": 8$usd}
    },
    "stop_reason": $stop_reason,
    "provider_requests": [{}, {}]
}
EOF
printf '{"type":"completed","status":"%s","exit_classification":"%s"}\n' "$status" "$classification"
printf '{"type":"run_outcome","exit_code":%s,"exit_classification":"%s"}\n' "$exit_code" "$classification"
exit "$exit_code"
