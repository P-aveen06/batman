#!/usr/bin/env bash
# Run on your Mac. Copies the Nightshift log files from the VM into ~/nightshift-logs/<UTC timestamp>/.
set -euo pipefail

vm=${NIGHTSHIFT_VM:-nightshift-test}
zone=${NIGHTSHIFT_ZONE:-us-central1-a}
stamp=$(date -u +%Y-%m-%dT%H-%MZ)
dest="$HOME/nightshift-logs/$stamp"
work="/tmp/nightshift-logs-$stamp-$$"
remote_tar="$work.tar.gz"
local_tmp=$(mktemp -d)
remote_made=false

cleanup() {
    if [[ "$remote_made" == true ]]; then
        gcloud compute ssh "$vm" --zone "$zone" \
            --command "rm -rf -- $(printf '%q' "$work") $(printf '%q' "$remote_tar")" >/dev/null 2>&1 \
            || printf 'Warning: could not remove %s and %s on %s\n' "$work" "$remote_tar" "$vm" >&2
    fi
    rm -rf -- "$local_tmp"
}
trap cleanup EXIT

# Runs on the VM as the SSH user. Root or service-owned files are copied with sudo, then given to the SSH user.
read -r -d '' remote_script <<'REMOTE' || true
set -euo pipefail
work=$1
src=/var/lib/nightshift/state
mkdir -m 700 "$work"
mkdir -p "$work/state/logs"

copy_file() {
    local rel=$1
    if sudo test -f "$src/$rel"; then
        sudo cp -p "$src/$rel" "$work/state/$rel"
    else
        echo "warning: missing on VM, skipped: state/$rel" >&2
    fi
}

copy_dir() {
    local rel=$1
    if sudo test -d "$src/$rel"; then
        mkdir -p "$work/state/$rel"
        sudo cp -rp "$src/$rel/." "$work/state/$rel/"
    else
        echo "warning: missing on VM, skipped: state/$rel/" >&2
    fi
}

copy_file logs/omega-trace.json
copy_dir logs/traces
copy_file logs/tirion.jsonl
copy_file run-log.jsonl
copy_dir journal

sudo chown -R "$(id -u):$(id -g)" "$work"
chmod -R u+rwX,go+rX "$work"
tar -C "$work" -czf "$work.tar.gz" state
REMOTE

remote_made=true
echo "==> Collecting logs on $vm ($zone)"
gcloud compute ssh "$vm" --zone "$zone" \
    --command "bash -c $(printf '%q' "$remote_script") nightshift $(printf '%q' "$work")"

echo "==> Downloading $remote_tar"
gcloud compute scp --zone "$zone" "$vm:$remote_tar" "$local_tmp/logs.tar.gz"

mkdir -p "$dest"
tar -xzf "$local_tmp/logs.tar.gz" -C "$dest"

echo "==> Logs saved to: $dest"
find "$dest" -type f | sed "s|^$dest/|  |" | sort
