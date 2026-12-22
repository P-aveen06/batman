#!/usr/bin/env bash
set -euo pipefail
set +x

step() { printf '\n==> %s\n' "$1"; }
die() { printf 'Error: %s\n' "$1" >&2; exit 1; }

step 'Check installer prerequisites'
(( EUID == 0 )) || die 'Run this installer as root.'

source_arg=''
start=false
while (( $# > 0 )); do
    case "$1" in
        --start) start=true ;;
        -*) die 'Usage: deploy/install.sh [source-dir] [--start]' ;;
        *)
            [[ -z "$source_arg" && -n "$1" ]] || die 'Expected at most one source directory.'
            source_arg=$1
            ;;
    esac
    shift
done

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
source_dir=$(cd -- "${source_arg:-$repo_root}" && pwd -P)
deploy_dir=/opt/batman
data_dir=/var/lib/nightshift
for file in package-lock.json harness/dispatcher.js deploy/nightshift-harness.service deploy/sudoers-nightshift-tirion; do
    [[ -f "$source_dir/$file" ]] || die "Missing source file: $file"
done
id paveenkumar >/dev/null 2>&1 || die 'The paveenkumar user must already exist.'
node_path=$(command -v node) || die 'Node must be on the installer PATH.'
[[ "$node_path" =~ ^/[[:alnum:]_./+-]+$ && -x "$node_path" ]] || die 'Install Node at an absolute executable path without spaces or special characters.'
node_dir=$(dirname -- "$node_path")
if [[ ! -f /usr/local/bin/tirion || ! -x /usr/local/bin/tirion ]]; then
    printf 'Warning: /usr/local/bin/tirion is missing or not executable\n' >&2
fi

step 'Create nightshift group and configure accounts'
if ! getent group nightshift >/dev/null; then
    groupadd --system nightshift
fi
if ! id tirion >/dev/null 2>&1; then
    useradd --system --create-home --home-dir /home/tirion --shell /usr/sbin/nologin tirion
fi
usermod --append --groups nightshift paveenkumar
usermod --append --groups nightshift tirion

step 'Sync the repo and install production dependencies'
if [[ ! "$source_dir" -ef "$deploy_dir" ]]; then
    if [[ "$source_dir" == "$deploy_dir/"* || "$deploy_dir" == "$source_dir/"* ]]; then
        die 'Source and destination must not contain each other.'
    fi
    install -d -- "$deploy_dir"
    rsync -a --delete --exclude node_modules --exclude .git --exclude '**/coverage' --exclude runs --exclude .env -- \
        "$source_dir/" "$deploy_dir/"
fi
chown -hR paveenkumar -- "$deploy_dir"
(
    cd -- "$deploy_dir"
    runuser -u paveenkumar -- env "PATH=$node_dir:$PATH" npm ci --omit=dev --workspace harness
)

step 'Create Nightshift state and shared workspace directories'
install -d -o paveenkumar -g nightshift -m 0750 -- \
    "$data_dir" "$data_dir/state" "$data_dir/state/journal" "$data_dir/state/attempts" "$data_dir/state/artifacts"
install -d -o paveenkumar -g nightshift -m 2770 -- \
    "$data_dir/workspaces" "$data_dir/npm-cache" "$data_dir/npm-cache/_logs"

step 'Check environment file ownership and modes'
if [[ -e /etc/nightshift || -L /etc/nightshift ]]; then
    if [[ ! -d /etc/nightshift || -L /etc/nightshift ]] ||
        ! env_dir_stat=$(stat -c '%a:%U:%G' -- /etc/nightshift) ||
        [[ "$env_dir_stat" != *:root:root ]] || (( (8#${env_dir_stat%%:*} & 0022) != 0 )); then
        die 'Expected a root:root directory without group or other write permission: /etc/nightshift'
    fi
fi
for env_file in /etc/nightshift/{opencode,github,sonar,harness}.env /etc/nightshift/projects.json; do
    if [[ ! -e "$env_file" && ! -L "$env_file" ]]; then
        printf 'Warning: missing %s\n' "$env_file" >&2
    elif [[ ! -f "$env_file" || -L "$env_file" || $(stat -c '%a:%U:%G' -- "$env_file") != '600:root:root' ]]; then
        die "Expected a regular root:root file with mode 0600: $env_file"
    fi
done
if [[ -f /etc/nightshift/projects.json ]] && ! "$node_path" "$deploy_dir/harness/lib/check-projects.js" /etc/nightshift/projects.json; then
    die 'Fix /etc/nightshift/projects.json, then run the installer again.'
fi

step 'Validate and install the sudoers drop-in'
tmp_dir=$(mktemp -d)
trap 'rm -rf -- "$tmp_dir"' EXIT
install -o root -g root -m 0440 -- "$deploy_dir/deploy/sudoers-nightshift-tirion" "$tmp_dir/nightshift-tirion"
visudo -cf "$tmp_dir/nightshift-tirion"
install -o root -g root -m 0440 -- "$tmp_dir/nightshift-tirion" /etc/sudoers.d/nightshift-tirion

step 'Install and enable the systemd unit'
unit="$deploy_dir/deploy/nightshift-harness.service"
if [[ "$node_path" != /usr/bin/node ]]; then
    sed "s|^ExecStart=/usr/bin/node |ExecStart=$node_path |" "$unit" > "$tmp_dir/nightshift-harness.service"
    unit="$tmp_dir/nightshift-harness.service"
fi
install -o root -g root -m 0644 -- "$unit" /etc/systemd/system/nightshift-harness.service
systemctl daemon-reload
systemctl enable nightshift-harness

if [[ "$start" == true ]]; then
    step 'Start the Nightshift harness'
    systemctl start nightshift-harness
fi
