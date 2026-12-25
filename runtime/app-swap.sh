#!/bin/sh
# Replace the installed CC Care.app with a staged, already verified copy once the
# running App has quit, then start the new one. Started by the App itself right
# before it quits. Arguments: <app pid> <installed app> <staged app> <backup app>
# [result file]
#
# The staged and backup paths must be the hidden siblings named by app-install.cjs
# in the installed App's own folder, so every move is a same-volume rename. Any
# failure puts the old App back. Exit status: 0 replaced, 2 bad arguments,
# 3 the old App did not quit, 4 nothing to do, 5/6 move failed (old App restored),
# 7 the new App did not start (old App restored), 8 automatic restore failed.
# Before reopening the installed App after a failure, record {"code":N} in the
# optional result file (…/app-update-result.json) so the
# relaunched App can say why nothing changed (macOS App Management refusing the
# rename shows up as 5 or 6).
set -u
trap '' HUP

{ [ "$#" -eq 4 ] || [ "$#" -eq 5 ]; } || exit 2
pid=$1 app=$2 staged=$3 backup=$4 result=${5:-}
open_cmd=${CC_CARE_OPEN:-/usr/bin/open}
pgrep_cmd=${CC_CARE_PGREP:-/usr/bin/pgrep}
identity_cmd=${CC_CARE_PROCESS_IDENTITY:-"$(dirname "$0")/native/process-identity"}
polls=${CC_CARE_SWAP_POLLS:-60}
waits=${CC_CARE_SWAP_WAITS:-600}

case $pid in '' | *[!0-9]*) exit 2 ;; esac
case $app in /*.app) ;; *) exit 2 ;; esac
dir=$(dirname "$app")
[ "$(dirname "$staged")" = "$dir" ] && [ "$(dirname "$backup")" = "$dir" ] || exit 2
case $(basename "$staged") in .CC\ Care.update-[0-9]*.app) ;; *) exit 2 ;; esac
case $(basename "$backup") in .CC\ Care.previous-[0-9]*.app) ;; *) exit 2 ;; esac
case $result in '' | /*/app-update-result.json) ;; *) exit 2 ;; esac

report() {
  [ -n "$result" ] || return 0
  # An older note is replaced; a failed write only means the App shows no reason.
  ( umask 077; printf '{"code":%s,"at":%s}\n' "$1" "$(date +%s)" >"$result.tmp" 2>/dev/null && mv -f "$result.tmp" "$result" 2>/dev/null ) || true
}

finish() {
  # Remove only the copies made for this swap.
  case $0 in
    */cc-care-swap-*/swap.sh) rm -f "$0" "$(dirname "$0")/process-identity"; rmdir "$(dirname "$0")" 2>/dev/null || true ;;
    */cc-care-swap-*.sh) rm -f "$0" ;;
  esac
  [ "$1" != 8 ] || report 8
  exit "$1"
}

# The user quit the App for this update; bring the installed one back after a refusal.
fail_and_reopen() {
  report "$1"
  [ ! -d "$app" ] || "$open_cmd" "$app" >/dev/null 2>&1
  finish "$1"
}

# Wait up to 60 s for the old App to quit.
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i + 1))
  [ "$i" -le "$waits" ] || finish 3
  sleep 0.1
done

if ! { [ -d "$staged" ] && [ ! -L "$staged" ] && [ -d "$app" ] && [ ! -L "$app" ] && [ ! -e "$backup" ] && [ ! -L "$backup" ]; }; then
  fail_and_reopen 4
fi

if ! mv "$app" "$backup"; then
  fail_and_reopen 5
fi
if ! mv "$staged" "$app"; then
  mv "$backup" "$app" || finish 8
  fail_and_reopen 6
fi
/usr/bin/xattr -dr com.apple.quarantine "$app" >/dev/null 2>&1

# Keep the backup on failure when a restored copy can be made. If copying
# fails, move the original back so the installation remains usable.
rollback_start() {
  if mv "$app" "$staged"; then
    restore=$(mktemp -d "$dir/.CC Care.restore.XXXXXX") || restore=
    if [ -n "$restore" ] && /usr/bin/ditto "$backup" "$restore/CC Care.app" &&
       mv "$restore/CC Care.app" "$app"; then
      rmdir "$restore" 2>/dev/null || true
      # Give the retained backup its full cleanup grace period after rollback.
      touch -m "$backup" 2>/dev/null || true
    else
      [ -z "$restore" ] || rm -rf "$restore"
      mv "$backup" "$app" || finish 8
    fi
    fail_and_reopen 7
  fi
  finish 8
}

"$open_cmd" "$app" >/dev/null 2>&1 || rollback_start
executable_dir=$(cd -P "$app/Contents/MacOS" && pwd -P) || rollback_start
expected="$executable_dir/CCCare"
started_target() {
  for candidate in $("$pgrep_cmd" -x CCCare); do
    case $candidate in '' | *[!0-9]*) continue ;; esac
    [ "$candidate" != "$pid" ] || continue
    actual=$("$identity_cmd" --executable "$candidate" 2>/dev/null) || continue
    [ "$actual" != "$expected" ] || return 0
  done
  return 1
}

i=0
until started_target; do
  i=$((i + 1))
  [ "$i" -le "$polls" ] || rollback_start
  sleep 0.5
done
rm -rf "$backup"
finish 0
