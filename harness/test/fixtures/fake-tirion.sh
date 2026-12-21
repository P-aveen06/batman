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

printf 'fake Tirion stdout\n'
printf 'fake Tirion stderr\n' >&2
if [ "${FAKE_TIRION_EMIT_SECRETS:-0}" = 1 ]; then
    printf 'stdout fake-token-harness-42 fake-token-sonar-42\n'
    printf 'stderr fake-token-github-42 fake-token-env-42 Authorization: Bearer dummy-value\n' >&2
fi
printf 'env=%s,%s,%s,%s,%s,%s\n' "${HARNESS_TOKEN-unset}" "${GITHUB_TOKEN-unset}" "${SONAR_TOKEN-unset}" \
    "${OPENCODE_API_KEY-unset}" "${GH_TOKEN-unset}" "${NIGHTSHIFT_GIT_TOKEN-unset}"

classification=success
status=completed
exit_code=0
case "$mode" in
    fail|incomplete-zero) classification=incomplete; status=incomplete; [ "$mode" != fail ] || exit_code=1 ;;
    success-nonzero) exit_code=7 ;;
    invalid) printf '{"bad":"fake-token-harness-42"' > "$result"; exit 0 ;;
    missing) exit 0 ;;
    success) ;;
    *) exit 2 ;;
esac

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
        "session": {"input_tokens": 30, "output_tokens": 8}
    },
    "provider_requests": [{}, {}]
}
EOF
exit "$exit_code"
