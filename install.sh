#!/bin/sh
# Install the latest rein source from GitHub without a package registry.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/processmission/rein/main/install.sh | sh
#
# Optional environment variables:
#   REIN_REF          GitHub branch or tag (default: main)
#   REIN_REPOSITORY   repository base URL (default: processmission/rein)
#   REIN_INSTALL_DIR  built source directory
#   REIN_BIN_DIR      directory receiving the rein command

set -eu

rein_die() {
    printf 'rein install: %s\n' "$*" >&2
    exit 1
}

if [ -z "${HOME:-}" ]; then
    rein_die 'HOME must be set'
fi

command -v curl >/dev/null 2>&1 || rein_die 'curl is required'
command -v tar >/dev/null 2>&1 || rein_die 'tar is required'
command -v mktemp >/dev/null 2>&1 || rein_die 'mktemp is required'
command -v node >/dev/null 2>&1 || rein_die 'Node.js 24 or newer is required'

rein_node_major=$(node -p 'Number(process.versions.node.split(".")[0])')
case "$rein_node_major" in
    ''|*[!0-9]*) rein_die 'could not determine the Node.js version' ;;
esac
[ "$rein_node_major" -ge 24 ] || rein_die "Node.js 24 or newer is required (found $rein_node_major)"

if command -v pnpm >/dev/null 2>&1; then
    rein_pnpm_mode=system
elif command -v corepack >/dev/null 2>&1; then
    rein_pnpm_mode=corepack
elif command -v npx >/dev/null 2>&1; then
    rein_pnpm_mode=npx
else
    rein_die 'pnpm, corepack, or npx is required to install dependencies'
fi

rein_run_pnpm() {
    case "$rein_pnpm_mode" in
        system) pnpm "$@" ;;
        corepack) corepack pnpm "$@" ;;
        npx) npx --yes pnpm@11.21.0 "$@" ;;
        *) rein_die 'invalid package-manager mode' ;;
    esac
}

rein_install_dir=${REIN_INSTALL_DIR:-"$HOME/.local/share/rein"}
rein_bin_dir=${REIN_BIN_DIR:-}

case "$rein_install_dir" in
    /*) ;;
    *) rein_install_dir="$(pwd)/$rein_install_dir" ;;
esac

case "$rein_install_dir" in
    ''|'/'|"$HOME"|"$HOME/"|'/usr'|'/usr/'|'/usr/local'|'/usr/local/')
        rein_die "unsafe install directory: $rein_install_dir"
        ;;
esac

if [ -z "$rein_bin_dir" ] && command -v npm >/dev/null 2>&1; then
    rein_npm_prefix=$(npm prefix --global 2>/dev/null || true)
    if [ -n "$rein_npm_prefix" ] && [ -d "$rein_npm_prefix/bin" ] && [ -w "$rein_npm_prefix/bin" ]; then
        rein_bin_dir="$rein_npm_prefix/bin"
    fi
fi
rein_bin_dir=${rein_bin_dir:-"$HOME/.local/bin"}

case "$rein_bin_dir" in
    /*) ;;
    *) rein_bin_dir="$(pwd)/$rein_bin_dir" ;;
esac

case "$rein_bin_dir" in
    ''|'/'|"$HOME"|"$HOME/")
        rein_die "unsafe bin directory: $rein_bin_dir"
        ;;
esac

rein_temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/rein-install.XXXXXX")
rein_stage_parent=
rein_old_install_backup="$rein_temp_dir/old-install"
rein_old_bin_backup="$rein_temp_dir/old-bin"
rein_install_moved=0
rein_new_install=0
rein_bin_moved=0
rein_bin_installed=0
rein_install_committed=0

rein_cleanup() {
    rein_status=$?
    trap - 0 1 2 3 15

    if [ "$rein_install_committed" -eq 0 ]; then
        if [ "$rein_bin_installed" -eq 1 ] && { [ -e "$rein_bin_path" ] || [ -L "$rein_bin_path" ]; }; then
            rm -R -- "$rein_bin_path"
        fi
        if [ "$rein_bin_moved" -eq 1 ] && [ -e "$rein_old_bin_backup" ]; then
            mv "$rein_old_bin_backup" "$rein_bin_path"
        fi
        if [ "$rein_new_install" -eq 1 ] && { [ -e "$rein_install_dir" ] || [ -L "$rein_install_dir" ]; }; then
            rm -R -- "$rein_install_dir"
        fi
        if [ "$rein_install_moved" -eq 1 ] && [ -e "$rein_old_install_backup" ]; then
            mv "$rein_old_install_backup" "$rein_install_dir"
        fi
    fi

    if [ -n "$rein_stage_parent" ] && [ -d "$rein_stage_parent" ]; then
        rm -R -- "$rein_stage_parent"
    fi
    if [ -n "${rein_temp_dir:-}" ] && [ -d "$rein_temp_dir" ]; then
        rm -R -- "$rein_temp_dir"
    fi
    exit "$rein_status"
}
trap rein_cleanup 0 1 2 3 15

rein_repository=${REIN_REPOSITORY:-https://github.com/processmission/rein}
rein_repository=${rein_repository%.git}
rein_ref=${REIN_REF:-main}
rein_archive_url=${REIN_ARCHIVE_URL:-"$rein_repository/archive/$rein_ref.tar.gz"}
rein_archive="$rein_temp_dir/rein.tar.gz"
rein_source_parent="$rein_temp_dir/source"
mkdir "$rein_source_parent"

printf 'rein install: downloading %s (%s)\n' "$rein_repository" "$rein_ref"
curl -fsSL --retry 3 "$rein_archive_url" -o "$rein_archive"
tar -xzf "$rein_archive" -C "$rein_source_parent"
rein_source_dir=$(find "$rein_source_parent" -mindepth 1 -maxdepth 1 -type d -print | head -n 1)
[ -n "$rein_source_dir" ] || rein_die 'GitHub archive did not contain a source directory'
[ -f "$rein_source_dir/package.json" ] || rein_die 'GitHub archive is not a rein package'

rein_package_name=$(node -e 'const p = require(process.argv[1]); process.stdout.write(p.name || "")' "$rein_source_dir/package.json")
rein_bin_entry=$(node -e 'const p = require(process.argv[1]); const b = typeof p.bin === "string" ? p.bin : p.bin && p.bin.rein; process.stdout.write(b || "")' "$rein_source_dir/package.json")
[ "$rein_package_name" = '@processmission/rein' ] || rein_die "unexpected package: $rein_package_name"
[ "$rein_bin_entry" = 'dist/bin.js' ] || rein_die "unexpected rein bin entry: $rein_bin_entry"

rein_install_parent=$(dirname "$rein_install_dir")
mkdir -p "$rein_install_parent"
rein_stage_parent=$(mktemp -d "$rein_install_parent/.rein-stage.XXXXXX")
rein_stage_dir="$rein_stage_parent/rein"
mv "$rein_source_dir" "$rein_stage_dir"

printf 'rein install: installing dependencies\n'
cd "$rein_stage_dir"
rein_run_pnpm install --frozen-lockfile
printf 'rein install: building dist/bin.js\n'
rein_run_pnpm build
[ -x "$rein_stage_dir/dist/bin.js" ] || rein_die 'build did not produce an executable dist/bin.js'

mkdir -p "$rein_bin_dir"
[ -w "$rein_bin_dir" ] || rein_die "bin directory is not writable: $rein_bin_dir"
rein_bin_path="$rein_bin_dir/rein"
rein_new_bin="$rein_bin_dir/.rein.new.$$"

if [ -e "$rein_install_dir" ] || [ -L "$rein_install_dir" ]; then
    mv "$rein_install_dir" "$rein_old_install_backup"
    rein_install_moved=1
fi
if ! mv "$rein_stage_dir" "$rein_install_dir"; then
    rein_die "could not activate $rein_install_dir"
fi
rein_new_install=1
rmdir "$rein_stage_parent" 2>/dev/null || true
rein_stage_parent=

if [ -e "$rein_bin_path" ] || [ -L "$rein_bin_path" ]; then
    mv "$rein_bin_path" "$rein_old_bin_backup"
    rein_bin_moved=1
fi
ln -s "$rein_install_dir/dist/bin.js" "$rein_new_bin"
if ! mv "$rein_new_bin" "$rein_bin_path"; then
    rein_die "could not activate $rein_bin_path"
fi
rein_bin_installed=1
rein_install_committed=1

printf 'rein install: installed %s\n' "$rein_bin_path"
case ":${PATH:-}:" in
    *:"$rein_bin_dir":*) ;;
    *)
        printf 'rein install: add this directory to PATH for the current shell:\n'
        printf "  export PATH=%s:\$PATH\n" "$rein_bin_dir"
        ;;
esac
printf '%s\n' 'rein install: run rein --help or rein'
