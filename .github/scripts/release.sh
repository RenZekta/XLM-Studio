#!/usr/bin/env bash
# Release logic for .github/workflows/build.yml (the header there explains the
# flow). The release tag is the version in .github/VERSION.
#
#   release.sh plan           Decide what this commit needs and write
#                             version / tag / action / desktop / mac to
#                             $GITHUB_OUTPUT. action:
#                               create   no release for the tag yet
#                               rebuild  release exists, app code changed
#                               retag    release exists, only docs changed
#                               fill     release is current, installers are
#                                        still pending
#                               none     nothing to do
#                             desktop is the JSON list of Windows and Linux
#                             runners to build on, mac says whether to build
#                             on macOS.
#   release.sh publish DIR    Apply the action from $RELEASE_ACTION with the
#                             Windows and Linux installers in DIR. DESKTOP_OS
#                             and BUILD_MAC are the plan outputs.
#   release.sh publish-mac DIR
#                             Attach the macOS installer in DIR.
#
# Platforms that are missing or outdated are listed in a marked block of the
# release notes, which is also what plan reads to decide what to build next.
#
# Needs: git, gh (preinstalled on GitHub runners), node, GH_TOKEN with
# contents:write for publish.
set -euo pipefail

SHA="${GITHUB_SHA:-$(git rev-parse HEAD)}"

die() { echo "::error::$*" >&2; exit 1; }

# Paths that never reach the installers; a push touching only these moves the
# tag (so the source archive is current) without rebuilding. Anything else is
# assumed shipped, so the default is to rebuild.
#
# docs/** and assets/** ship despite their names (extraResources in
# electron-builder.yml, plus the installer and desktop icons), and
# .github/VERSION is the app version: all three are matched as packaged ahead
# of the unpackaged list. `*` in a case pattern crosses `/`, so `.github/*`
# matches at any depth.
only_unpackaged() {
  local path
  while IFS= read -r path; do
    case "$path" in
      # Before assets/*: the banner is README-only.
      assets/github-banner.png) ;;
      .github/VERSION|docs/*|assets/*) return 1 ;;
      .github/*) ;;
      *.md|LICENSE|.gitignore|.gitattributes|scripts/*-verify.js|scripts/brand-assets.py) ;;
      *) return 1 ;;
    esac
  done
}

load_version() {
  VERSION="$(node scripts/sync-version.js --print)" || die ".github/VERSION is missing or invalid"
  TAG="$VERSION"
}

emit() {
  echo "$1=$2"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$1=$2" >> "$GITHUB_OUTPUT"; fi
}

ALL_OS="windows-latest ubuntu-latest macos-latest"

label() {
  case "$1" in
    windows-latest) echo Windows ;;
    ubuntu-latest) echo Linux ;;
    macos-latest) echo macOS ;;
    *) echo "$1" ;;
  esac
}

# The extension that proves a platform's installer was built.
has_installer() {
  case "$2" in
    windows-latest) compgen -G "$1/*.exe" >/dev/null ;;
    ubuntu-latest) compgen -G "$1/*.AppImage" >/dev/null ;;
    macos-latest) compgen -G "$1/*.dmg" >/dev/null ;;
    *) return 1 ;;
  esac
}

# '["a","b"]' -> 'a b'
os_list() { printf '%s' "$1" | tr -d '[]"' | tr ',' ' '; }

# 'a b' -> '["a","b"]'
json_list() {
  local out="" os
  for os in "$@"; do out+="${out:+,}\"$os\""; done
  echo "[$out]"
}

# csv without one entry
drop_os() {
  local out="" os
  for os in ${1//,/ }; do
    [ "$os" = "$2" ] || out+="${out:+,}$os"
  done
  printf '%s' "$out"
}

# Pending platforms (csv of runner labels) recorded in the release notes.
read_pending() {
  { gh release view "$TAG" --json body -q .body 2>/dev/null || true; } \
    | tr -d '\r' \
    | sed -n 's/^<!-- pending:start \(.*\) -->$/\1/p' \
    | head -n1
}

pending_block() {
  local os labels=""
  [ -n "$1" ] || return 0
  for os in ${1//,/ }; do labels+="${labels:+, }$(label "$os")"; done
  printf '<!-- pending:start %s -->\n\n> Not available yet: %s. Added here when the build succeeds.\n<!-- pending:end -->' "$1" "$labels"
}

# Rewrites the pending block in the release notes: right below the banner on
# the first line, absent when nothing is pending.
set_pending() {
  local body new notes
  body="$(gh release view "$TAG" --json body -q .body | tr -d '\r')"
  new="$(printf '%s\n' "$body" | BLOCK="$(pending_block "$1")" awk '
    /^<!-- pending:start / { skip = 1 }
    !skip { lines[++n] = $0 }
    /^<!-- pending:end -->$/ { skip = 0 }
    END {
      block = ENVIRON["BLOCK"]
      for (i = 1; i <= n; i++) {
        print lines[i]
        if (i == 1 && block != "") print block
      }
      if (n == 0 && block != "") print block
    }')"
  if [ "$new" != "$body" ]; then
    notes="$(mktemp)"
    printf '%s\n' "$new" > "$notes"
    gh release edit "$TAG" --notes-file "$notes"
    rm -f "$notes"
    echo "Pending platforms: ${1:-none}."
  fi
}

# Another run of this workflow that is queued or running.
other_run_active() {
  local status id
  for status in queued in_progress; do
    for id in $(gh run list --workflow build.yml --status "$status" --json databaseId -q '.[].databaseId'); do
      [ "$id" = "${GITHUB_RUN_ID:-}" ] || return 0
    done
  done
  return 1
}

tag_commit() { git rev-parse "refs/tags/$TAG^{commit}" 2>/dev/null || true; }

# True when the release tag is already ahead of this commit.
superseded() {
  local current
  current="$(tag_commit)"
  [ -n "$current" ] && [ "$current" != "$SHA" ] && git merge-base --is-ancestor "$SHA" "$current"
}

plan() {
  load_version
  emit version "$VERSION"
  emit tag "$TAG"

  local action targets="" changed
  changed="$(mktemp)"
  if [ "${GITHUB_EVENT_NAME:-}" = schedule ] && other_run_active; then
    echo "Another run is still active."
    action=none
  elif ! gh release view "$TAG" >/dev/null 2>&1; then
    echo "No release for $TAG yet."
    action=create
    targets="$ALL_OS"
  elif [ "${FORCE_REBUILD:-false}" = "true" ]; then
    echo "Release $TAG exists, rebuild forced."
    action=rebuild
    targets="$ALL_OS"
  else
    local built
    built="$(tag_commit)"
    if [ "$built" = "$SHA" ]; then
      echo "Release $TAG already points at this commit."
      action=none
    elif [ -n "$built" ] && git diff --name-only "$built" "$SHA" > "$changed" 2>/dev/null; then
      if only_unpackaged < "$changed"; then
        echo "Release $TAG exists, only unpackaged files changed since ${built:0:7}."
        action=retag
      else
        echo "Release $TAG exists, packaged files changed since ${built:0:7}:"
        sed 's/^/  /' "$changed"
        action=rebuild
        targets="$ALL_OS"
      fi
    else
      echo "Release $TAG exists but its tag is missing or not in history."
      action=rebuild
      targets="$ALL_OS"
    fi
    if [ "$action" = retag ] || [ "$action" = none ]; then
      targets="$(read_pending)"
      targets="${targets//,/ }"
      if [ -n "$targets" ]; then
        echo "Pending installers: $targets."
        [ "$action" = none ] && action=fill
      fi
    fi
  fi
  rm -f "$changed"

  local desktop=() os mac=false
  for os in $targets; do
    if [ "$os" = macos-latest ]; then mac=true; else desktop+=("$os"); fi
  done
  emit action "$action"
  emit desktop "$(json_list ${desktop[@]+"${desktop[@]}"})"
  emit mac "$mac"
}

# GitHub stores spaces in asset names as dots. Uploading under that name
# up front lets --clobber find and replace the existing asset on a rebuild.
stage_assets() {
  local dir="$1" file base
  STAGE="$(mktemp -d)"
  trap 'rm -rf "$STAGE"' EXIT
  for file in "$dir"/*; do
    [ -f "$file" ] || continue
    base="$(basename "$file")"
    cp "$file" "$STAGE/${base// /.}"
  done
}

move_tag() {
  if [ "$(tag_commit)" != "$SHA" ]; then
    git tag -f "$TAG" "$SHA"
    git push -f origin "refs/tags/$TAG"
    echo "Moved tag $TAG to ${SHA:0:7}."
  fi
}

publish() {
  local dir="${1:?installer directory}" action="${RELEASE_ACTION:?RELEASE_ACTION not set}"
  local os built=0 pending=""
  load_version

  for os in $(os_list "${DESKTOP_OS:-[]}"); do
    if has_installer "$dir" "$os"; then
      built=$((built + 1))
    else
      echo "::warning::No $(label "$os") installer was built."
      pending+="${pending:+,}$os"
    fi
  done
  if [ "${BUILD_MAC:-false}" = true ]; then pending+="${pending:+,}macos-latest"; fi

  case "$action" in
    create|rebuild)
      if [ "$built" -eq 0 ]; then
        echo "::warning::No installers were built; the release is unchanged."
        return 0
      fi
      ;;
  esac

  case "$action" in
    create)
      stage_assets "$dir"
      local flags=() notes block
      case "$VERSION" in *-*) flags+=(--prerelease) ;; esac
      notes="![XLM Studio](https://github.com/${GITHUB_REPOSITORY}/raw/main/assets/github-banner.png)"
      block="$(pending_block "$pending")"
      if [ -n "$block" ]; then notes+=$'\n'"$block"; fi
      gh release create "$TAG" "$STAGE"/* ${flags[@]+"${flags[@]}"} \
        --title "Release $VERSION" --target "$SHA" --generate-notes --notes "$notes"
      echo "Created release $TAG."
      ;;
    rebuild|retag|fill)
      if superseded; then
        echo "::notice::Release $TAG is already at a newer commit than ${SHA:0:7}."
        return 0
      fi
      if [ "$built" -gt 0 ]; then
        stage_assets "$dir"
        gh release upload "$TAG" "$STAGE"/* --clobber
        echo "Replaced installers on release $TAG."
      fi
      [ "$action" = fill ] || move_tag
      set_pending "$pending"
      ;;
    *)
      die "unknown RELEASE_ACTION '$action'"
      ;;
  esac
}

# Attaches the macOS installer, but only to a release at the commit it was
# built from: a build that finishes after the tag moved on is out of date.
publish_mac() {
  local dir="${1:?installer directory}"
  load_version
  has_installer "$dir" macos-latest || die "no macOS installer found in $dir"
  if [ "$(tag_commit)" != "$SHA" ]; then
    echo "::notice::Release $TAG is no longer at ${SHA:0:7}; the macOS installer is not attached."
    return 0
  fi
  stage_assets "$dir"
  gh release upload "$TAG" "$STAGE"/* --clobber
  echo "Attached the macOS installer to release $TAG."
  set_pending "$(drop_os "$(read_pending)" macos-latest)"
}

case "${1:-}" in
  plan) plan ;;
  publish) shift; publish "$@" ;;
  publish-mac) shift; publish_mac "$@" ;;
  *) die "usage: release.sh plan | publish DIR | publish-mac DIR" ;;
esac
