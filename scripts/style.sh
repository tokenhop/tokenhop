#!/usr/bin/env bash
set -euo pipefail

SCRIPT_PATH="${BASH_SOURCE[0]}"
while [[ -L "$SCRIPT_PATH" ]]; do
  SCRIPT_BASE_DIR="$(cd -P "$(dirname "$SCRIPT_PATH")" >/dev/null 2>&1 && pwd)"
  SCRIPT_PATH="$(readlink "$SCRIPT_PATH")"

  if [[ "$SCRIPT_PATH" != /* ]]; then
    SCRIPT_PATH="${SCRIPT_BASE_DIR}/${SCRIPT_PATH}"
  fi
done
SCRIPT_DIR="$(cd -P "$(dirname "$SCRIPT_PATH")" >/dev/null 2>&1 && pwd)"

# shellcheck source=bin/lib/modified-files.sh
source "$SCRIPT_DIR/lib/modified-files.sh"
# shellcheck source=bin/lib/shellcheck-resolve.sh
source "$SCRIPT_DIR/lib/shellcheck-resolve.sh"

PROJECT_ROOT="$(detect_project_root)"
readonly PROJECT_ROOT
# This tooling is tailored to tokenhop's JavaScript, docs and shell tooling.
readonly DOCS_PROJECT_DIR="${DOCS_PROJECT_DIR:-$PROJECT_ROOT}"

BIOME_SUFFIXES=(".js" ".jsx" ".mjs" ".cjs" ".css" ".json" ".jsonc")
DOCS_SUFFIXES=(".md" ".mdx" ".yaml" ".yml")

scope_noun() {
  case "${1:-all}" in
    staged) printf 'staged\n' ;;
    unstaged) printf 'unstaged\n' ;;
    *) printf 'modified\n' ;;
  esac
}

require_command() {
  local command_name="$1"

  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing required command: ${command_name}" >&2
    return 1
  fi
}

relativize_paths() {
  local base_dir="${1%/}"
  shift

  local path_value
  for path_value in "$@"; do
    if [[ "$path_value" == "$base_dir/"* ]]; then
      printf '%s\n' "${path_value#"$base_dir"/}"
    elif [[ "$path_value" == "$base_dir" ]]; then
      printf '.\n'
    fi
  done
}

path_prefix_for() {
  local target_dir="$1"
  local prefix

  prefix="$(path_relative_to_root "$PROJECT_ROOT" "$target_dir" || true)"
  if [[ -n "$prefix" ]]; then
    printf '%s/\n' "$prefix"
  else
    printf '\n'
  fi
}

list_style_paths() {
  local git_scope="$1"
  local prefix="$2"
  shift 2

  if [[ -n "$git_scope" ]]; then
    list_modified_repo_paths "$git_scope" "$prefix" "$@"
  else
    list_repo_paths "$prefix" "$@"
  fi
}

print_no_files() {
  local git_scope="$1"
  local description="$2"

  if [[ -n "$git_scope" ]]; then
    echo "No $(scope_noun "$git_scope") ${description}."
  else
    echo "No ${description} found."
  fi
}

run_biome() {
  local mode="$1"
  local git_scope="$2"
  local -a files=()

  mapfile -t files < <(list_style_paths "$git_scope" "" "${BIOME_SUFFIXES[@]}")
  echo "=== Biome ==="
  if (( ${#files[@]} == 0 )); then
    print_no_files "$git_scope" "JS, JSON or CSS files"
    return 0
  fi

  require_command npx || return 1

  local -a relative_files=()
  mapfile -t relative_files < <(relativize_paths "$PROJECT_ROOT" "${files[@]}")
  (
    cd "$PROJECT_ROOT" || exit 1
    if [[ "$mode" == format ]]; then
      npx @biomejs/biome format --write --no-errors-on-unmatched "${relative_files[@]}" || exit 1
      mode=fix
    fi
    case "$mode" in
      check) npx @biomejs/biome ci --no-errors-on-unmatched "${relative_files[@]}" ;;
      fix) npx @biomejs/biome check --fix --no-errors-on-unmatched "${relative_files[@]}" ;;
    esac
  )
}

run_shell_lint() {
  local git_scope="$1"
  local -a shell_files=()

  mapfile -t shell_files < <(list_style_paths "$git_scope" "" ".sh")
  echo "=== Shell: shellcheck ==="
  if (( ${#shell_files[@]} == 0 )); then
    print_no_files "$git_scope" "shell scripts"
    return 0
  fi

  resolve_shellcheck_bin || return 1
  "$SHELLCHECK_BIN" --severity=warning "${shell_files[@]}"
}

run_docs() {
  local mode="$1"
  local git_scope="$2"
  local docs_prefix
  local -a docs_files=()

  docs_prefix="$(path_prefix_for "$DOCS_PROJECT_DIR")"
  mapfile -t docs_files < <(list_style_paths "$git_scope" "$docs_prefix" "${DOCS_SUFFIXES[@]}")
  if (( ${#docs_files[@]} == 0 )); then
    echo "=== Docs ==="
    print_no_files "$git_scope" "docs files"
    return 0
  fi

  require_command npx || return 1

  local -a docs_relative_files=()
  mapfile -t docs_relative_files < <(relativize_paths "$DOCS_PROJECT_DIR" "${docs_files[@]}")

  local prettier_action=--check
  if [[ "$mode" != check ]]; then
    prettier_action=--write
  fi

  local exit_code=0
  if [[ "$mode" != format ]]; then
    run_markdownlint "$mode" "${docs_relative_files[@]}" || exit_code=1
  fi

  local -a prettier_args=()
  if [[ -f "$DOCS_PROJECT_DIR/.prettierignore" ]]; then
    prettier_args+=(--ignore-path "$DOCS_PROJECT_DIR/.prettierignore")
  fi
  if [[ -f "$DOCS_PROJECT_DIR/.prettierrc" ]]; then
    prettier_args+=(--config "$DOCS_PROJECT_DIR/.prettierrc")
  fi

  echo "=== Docs: prettier ==="
  (cd "$DOCS_PROJECT_DIR" && npx prettier "$prettier_action" "${docs_relative_files[@]}" "${prettier_args[@]}") || exit_code=1
  return "$exit_code"
}

run_markdownlint() {
  local mode="$1"
  shift

  echo "=== Markdown: markdownlint ==="
  local -a markdown_files=()
  local file
  for file in "$@"; do
    case "$file" in
      *.md|*.mdx) markdown_files+=("$file") ;;
    esac
  done

  if (( ${#markdown_files[@]} == 0 )); then
    echo "No Markdown files to lint."
    return 0
  fi

  local -a args=()
  if [[ "$mode" == fix ]]; then
    args+=(--fix)
  fi
  if [[ -f "$DOCS_PROJECT_DIR/.markdownlintignore" ]]; then
    args+=(--ignore-path "$DOCS_PROJECT_DIR/.markdownlintignore")
  fi

  local config
  for config in .markdownlint.json .markdownlint.jsonc .markdownlint.yaml .markdownlint.yml; do
    if [[ -f "$DOCS_PROJECT_DIR/$config" ]]; then
      args+=(--config "$DOCS_PROJECT_DIR/$config")
      break
    fi
  done

  (cd "$DOCS_PROJECT_DIR" && npx markdownlint-cli "${args[@]}" "${markdown_files[@]}")
}

style_usage() {
  cat <<'EOF'
Usage: style.sh <command> [options]

Commands:
  lint     Run Biome, markdownlint, Prettier and ShellCheck
  format   Format files with Biome and Prettier

Run `style.sh <command> --help` for options.
EOF
}

lint_usage() {
  cat <<'EOF'
Usage: style.sh lint [--fix] [--modified|--staged|--unstaged] [--biome] [--docs] [--shell] [--all]

Options:
  --fix       Apply auto-fixes where supported
  --modified  Staged, unstaged and untracked files
  --staged    Files staged in the git index
  --unstaged  Unstaged and untracked files
  --biome     JS, JSON and CSS (legacy alias: --ts)
  --docs      Markdown and YAML
  --shell     Shell scripts
  --all       All checks (default)

PROJECT_ROOT defaults to the git root for $PWD.
DOCS_PROJECT_DIR defaults to PROJECT_ROOT.
EOF
}

format_usage() {
  cat <<'EOF'
Usage: style.sh format [--modified|--staged|--unstaged] [--biome] [--docs] [--all]

Options:
  --modified  Staged, unstaged and untracked files
  --staged    Files staged in the git index
  --unstaged  Unstaged and untracked files
  --biome     JS, JSON and CSS (legacy alias: --ts)
  --docs      Markdown and YAML
  --all       All formatters (default)

PROJECT_ROOT defaults to the git root for $PWD.
DOCS_PROJECT_DIR defaults to PROJECT_ROOT.
EOF
}

_set_git_scope_or_die() {
  local -n _scope_ref="$1"
  local new_scope="$2"
  local usage_fn="$3"

  if [[ -n "$_scope_ref" ]]; then
    echo "Cannot combine --modified, --staged, and --unstaged (already set to '${_scope_ref}')." >&2
    "$usage_fn" >&2
    exit 1
  fi
  _scope_ref="$new_scope"
}

run_lint_command() {
  local mode=check
  local git_scope=""
  local run_biome=0
  local run_docs=0
  local run_shell=0
  local exit_code=0

  while (( $# > 0 )); do
    case "$1" in
      --fix) mode=fix ;;
      --modified) _set_git_scope_or_die git_scope all lint_usage ;;
      --staged) _set_git_scope_or_die git_scope staged lint_usage ;;
      --unstaged) _set_git_scope_or_die git_scope unstaged lint_usage ;;
      --biome|--ts) run_biome=1 ;;
      --docs) run_docs=1 ;;
      --shell) run_shell=1 ;;
      --all) run_biome=1; run_docs=1; run_shell=1 ;;
      --help|-h) lint_usage; return 0 ;;
      *) echo "Unknown arg for lint: $1" >&2; lint_usage >&2; return 1 ;;
    esac
    shift
  done

  if (( !run_biome && !run_docs && !run_shell )); then
    run_biome=1
    run_docs=1
    run_shell=1
  fi

  if (( run_biome )); then
    run_biome "$mode" "$git_scope" || exit_code=1
  fi
  if (( run_docs )); then
    run_docs "$mode" "$git_scope" || exit_code=1
  fi
  if (( run_shell )); then
    run_shell_lint "$git_scope" || exit_code=1
  fi
  return "$exit_code"
}

run_format_command() {
  local git_scope=""
  local run_biome=0
  local run_docs=0
  local exit_code=0

  while (( $# > 0 )); do
    case "$1" in
      --modified) _set_git_scope_or_die git_scope all format_usage ;;
      --staged) _set_git_scope_or_die git_scope staged format_usage ;;
      --unstaged) _set_git_scope_or_die git_scope unstaged format_usage ;;
      --biome|--ts) run_biome=1 ;;
      --docs) run_docs=1 ;;
      --all) run_biome=1; run_docs=1 ;;
      --help|-h) format_usage; return 0 ;;
      *) echo "Unknown arg for format: $1" >&2; format_usage >&2; return 1 ;;
    esac
    shift
  done

  if (( !run_biome && !run_docs )); then
    run_biome=1
    run_docs=1
  fi

  if (( run_biome )); then
    run_biome format "$git_scope" || exit_code=1
  fi
  if (( run_docs )); then
    run_docs format "$git_scope" || exit_code=1
  fi
  if (( exit_code == 0 )); then
    echo "All formatting complete."
  fi
  return "$exit_code"
}

main() {
  if (( $# == 0 )); then
    style_usage
    exit 1
  fi

  local command="$1"
  shift

  case "$command" in
    lint)
      run_lint_command "$@"
      ;;
    format)
      run_format_command "$@"
      ;;
    --help|-h|help)
      style_usage
      ;;
    *)
      echo "Unknown command: $command" >&2
      style_usage >&2
      exit 1
      ;;
  esac
}

main "$@"
