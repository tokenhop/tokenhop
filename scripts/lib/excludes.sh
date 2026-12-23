#!/usr/bin/env bash
# excludes.sh — canonical list of well-known paths every formatter/linter skips.
#
# Source from any script that filters repo paths:
#   # shellcheck source=./excludes.sh
#   . "${BASH_SOURCE%/*}/excludes.sh"
#
# Consumers: modified-files.sh filter step.

if [[ -n "${STYLE_EXCLUDES_LOADED:-}" ]]; then
    return 0
fi
readonly STYLE_EXCLUDES_LOADED=1

# Paths are matched against repo-relative file paths via path_is_excluded():
# every STYLE_EXCLUDES entry matches ROOT-RELATIVE — a path is excluded when it
# equals the entry OR begins with "<entry>/". Entries that are ALSO listed in
# STYLE_EXCLUDES_ANY_DEPTH additionally match at any depth (so nested vendored
# copies like packages/x/node_modules/... are pruned too). Keep entries in the
# form they appear in the worktree (no leading or trailing slash).
STYLE_EXCLUDES=(
    # Language package / build output
    node_modules
    target
    build
    dist
    out
    coverage
    vendor

    # Python environments & cache
    .venv
    venv
    env
    __pycache__
    .mypy_cache
    .pytest_cache
    .ruff_cache

    # JS meta-framework caches
    .next
    .nuxt
    .cache

    # Infrastructure tooling
    .terraform

    # Generated plugin bundles (this repo's source-of-truth pattern; harmless
    # as defaults because these names are specific to ycc).
    .cursor-plugin
    .codex-plugin
    .opencode-plugin
)

# Subset of STYLE_EXCLUDES whose names must NEVER hold first-class source and are
# therefore pruned at ANY depth (not just repo root). Generic words that can
# legitimately name a nested source directory (env, build, out, dist, coverage,
# target, ...) are deliberately NOT here — they stay root-relative so tracked
# nested source is never silently dropped from detection or linting.
STYLE_EXCLUDES_ANY_DEPTH=(
    node_modules
    vendor
    .venv
    venv
    __pycache__
    .mypy_cache
    .pytest_cache
    .ruff_cache
)

# path_is_excluded REL_PATH
#   Return 0 when the repo-relative path REL_PATH is covered by an exclude entry.
#   All STYLE_EXCLUDES entries match root-relative (equal, or under "<entry>/");
#   STYLE_EXCLUDES_ANY_DEPTH names additionally match nested occurrences.
path_is_excluded() {
    local rel="$1" entry
    for entry in "${STYLE_EXCLUDES[@]}"; do
        if [[ "$rel" == "$entry" || "$rel" == "$entry"/* ]]; then
            return 0
        fi
    done
    for entry in "${STYLE_EXCLUDES_ANY_DEPTH[@]}"; do
        if [[ "$rel" == */"$entry" || "$rel" == */"$entry"/* ]]; then
            return 0
        fi
    done
    return 1
}
