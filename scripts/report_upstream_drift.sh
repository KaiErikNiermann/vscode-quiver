#!/usr/bin/env bash
# Compare the vendored q.uiver commit with upstream HEAD and keep one GitHub issue in step:
# open it when upstream moves ahead, comment when it moves again, close it once caught up.
#
# DRY_RUN=1 prints the report and touches nothing. ISSUE_ASSIGNEE is assigned to a new issue.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
METADATA_FILE="${METADATA_FILE:-${REPO_ROOT}/vendor/quiver/VENDOR_METADATA.json}"
UPSTREAM="varkor/quiver"
LABEL="upstream-drift"
MAX_COMMITS=50

pinned="$(jq -er '.resolved_commit' "${METADATA_FILE}")"
head="$(gh api "repos/${UPSTREAM}/commits/HEAD" --jq '.sha')"

open_issue=""
if [[ -z "${DRY_RUN:-}" ]]; then
  open_issue="$(gh issue list --label "${LABEL}" --state open --json number --jq '.[0].number // empty')"
fi

if [[ "${pinned}" == "${head}" ]]; then
  echo "Vendored q.uiver is up to date with upstream (${head:0:7})"
  if [[ -n "${open_issue}" ]]; then
    gh issue close "${open_issue}" --comment "The vendored copy now matches upstream (\`${head:0:7}\`)."
  fi
  exit 0
fi

compare="$(gh api "repos/${UPSTREAM}/compare/${pinned}...${head}")"
ahead="$(jq -r '.ahead_by' <<<"${compare}")"
title="Vendored q.uiver is behind upstream"
marker="<!-- upstream-head: ${head} -->"

# Commit subjects are quoted as code, so an upstream "#123" or "@name" neither links to this
# repository nor notifies anyone. The compare API lists oldest first; keep the newest.
commits="$(jq -r --argjson max "${MAX_COMMITS}" --arg repo "${UPSTREAM}" '
  .commits | reverse | .[:$max][]
  | "- [\(.sha[:7])](https://github.com/\($repo)/commit/\(.sha)) "
    + "\(.commit.committer.date[:10]) `\(.commit.message | split("\n")[0] | gsub("`"; "\u0027"))`"
' <<<"${compare}")"

body="${marker}
Upstream [${UPSTREAM}](https://github.com/${UPSTREAM}) is ${ahead} commit(s) ahead of the vendored copy.

- Vendored: \`${pinned}\`
- Upstream: \`${head}\`
- [Full diff](https://github.com/${UPSTREAM}/compare/${pinned}...${head})

## Commits, newest first

${commits}

## To sync

Set \`QUIVER_REF_DEFAULT\` in \`scripts/vendor_quiver.sh\` to the upstream commit, run \`just sync\`, and fix any patch in \`patches/quiver/\` that no longer applies."

if [[ -n "${DRY_RUN:-}" ]]; then
  printf '%s\n\n%s\n' "${title}" "${body}"
  exit 0
fi

if [[ -z "${open_issue}" ]]; then
  gh label create "${LABEL}" --force --color fbca04 --description "The vendored q.uiver is behind upstream"
  create_args=(--title "${title}" --label "${LABEL}" --body "${body}")
  if [[ -n "${ISSUE_ASSIGNEE:-}" ]]; then
    create_args+=(--assignee "${ISSUE_ASSIGNEE}")
  fi
  gh issue create "${create_args[@]}"
  exit 0
fi

if [[ "$(gh issue view "${open_issue}" --json body --jq '.body')" == *"${marker}"* ]]; then
  echo "Issue #${open_issue} already reports upstream ${head:0:7}"
  exit 0
fi

# Editing a body notifies nobody, so a comment announces the move.
gh issue edit "${open_issue}" --body "${body}"
gh issue comment "${open_issue}" --body "Upstream moved to \`${head:0:7}\`, now ${ahead} commit(s) ahead. The description is updated."
