#!/usr/bin/env bash
# Suggest the next version from the commits since the last release tag.
#
#   suggest-bump.sh [--even-minor] [--tag-prefix v] [--since REF]
#
# Rules (semver; one level lower while the major version is 0):
#   breaking change          -> major   (0.x: minor)
#   3+ features, 0.x only    -> minor
#   1+ features              -> minor   (0.x: patch)
#   1+ fixes                 -> patch
#   only docs/chore/ci/etc   -> none    (nothing worth a release)
#
# Prints the commit buckets and a suggestion. It never edits, commits or tags.
# Commits that follow no convention land in "other"; read them and adjust.
set -euo pipefail

EVEN_MINOR=false
PREFIX="v"
SINCE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --even-minor) EVEN_MINOR=true ;;
    --tag-prefix) PREFIX="$2"; shift ;;
    --since) SINCE="$2"; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
  shift
done

# Latest clean MAJOR.MINOR.PATCH tag. `vv1.2.3` and pre-release tags never match.
if [[ -z "$SINCE" ]]; then
  SINCE="$(git tag --list "${PREFIX}[0-9]*" --sort=-v:refname \
    | grep -E "^${PREFIX}[0-9]+\.[0-9]+\.[0-9]+$" | head -1 || true)"
fi

if [[ -n "$SINCE" ]]; then
  CURRENT="${SINCE#"$PREFIX"}"
  RANGE="${SINCE}..HEAD"
else
  CURRENT="0.0.0"
  RANGE="HEAD"
  echo "No release tag yet: counting every commit, base version 0.0.0" >&2
fi

feat=(); fix=(); brk=(); other=()
while IFS= read -r -d '' rec; do
  rec="${rec#"${rec%%[![:space:]]*}"}"   # git adds a newline between records
  subject="${rec%%$'\x1f'*}"
  body="${rec#*$'\x1f'}"
  lc="$(printf '%s' "$subject" | tr '[:upper:]' '[:lower:]')"
  case "$lc" in
    release*|chore\(release\)*|merge\ *|revert\ \"*) continue ;;
  esac
  if [[ "$lc" =~ ^[a-z]+(\(.+\))?!: ]] || grep -q 'BREAKING[ -]CHANGE' <<<"$body"; then
    brk+=("$subject")
  elif [[ "$lc" =~ ^feat(\(.+\))?: ]] || [[ "$lc" =~ ^(add|implement|introduce)[[:space:]] ]]; then
    feat+=("$subject")
  elif [[ "$lc" =~ ^fix(\(.+\))?: ]] || [[ "$lc" =~ ^fix(es|ed)?[[:space:]] ]]; then
    fix+=("$subject")
  else
    other+=("$subject")
  fi
done < <(git log "$RANGE" --no-merges --format='%s%x1f%b%x00')

show() { local t="$1"; shift; echo "$t ($#)"; for s in "$@"; do echo "  - $s"; done; }
show "breaking" "${brk[@]+"${brk[@]}"}"
show "features" "${feat[@]+"${feat[@]}"}"
show "fixes"    "${fix[@]+"${fix[@]}"}"
show "other"    "${other[@]+"${other[@]}"}"

IFS=. read -r MA MI PA <<<"$CURRENT"
level=none
if   (( ${#brk[@]} ));  then level=major
elif (( ${#feat[@]} )); then level=minor
elif (( ${#fix[@]} ));  then level=patch
fi
if (( MA == 0 )); then
  case "$level" in
    major) level=minor ;;
    minor) (( ${#feat[@]} >= 3 )) || level=patch ;;
  esac
fi

case "$level" in
  major) MA=$((MA+1)); MI=0; PA=0 ;;
  minor) MI=$((MI+1)); PA=0 ;;
  patch) PA=$((PA+1)) ;;
  none)  echo; echo "suggestion: none (no feature, fix or breaking commit since ${SINCE:-the start})"; exit 0 ;;
esac
if $EVEN_MINOR && (( MI % 2 == 1 )); then MI=$((MI+1)); [[ $level == patch ]] && PA=0; fi

echo
echo "last tag:   ${SINCE:-none}"
echo "suggestion: ${level}  ${CURRENT} -> ${MA}.${MI}.${PA}  (tag ${PREFIX}${MA}.${MI}.${PA})"
echo "Confirm with the user; judge the \"other\" bucket by hand."
