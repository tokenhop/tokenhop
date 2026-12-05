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
# This vendored bundle is tailored to tokenhop's JavaScript, docs and shell tooling.
readonly DOCS_PROJECT_DIR="${DOCS_PROJECT_DIR:-$PROJECT_ROOT}"
readonly BUNDLE_DEST_DIR_NAME="scripts"
readonly BUNDLE_MANIFEST_FILE=".style-bundle-manifest"

BIOME_SUFFIXES=(".js" ".jsx" ".mjs" ".cjs" ".css" ".json" ".jsonc")
DOCS_SUFFIXES=(".md" ".mdx" ".yaml" ".yml")

BUNDLE_MANAGED_FILES=(
  "style.sh"
  "format.sh"
  "lint.sh"
  "init-formatters.sh"
  "install-shellcheck.sh"
  "lib/excludes.sh"
  "lib/modified-files.sh"
  "lib/shellcheck-resolve.sh"
  "lib/shellcheck-version.sh"
  "templates/markdownlint.json"
  "templates/markdownlintignore"
  "templates/prettierrc.json"
  "templates/prettierignore"
  "templates/biome.json"
)

print_info() {
  echo "[INFO] $*"
}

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

array_contains() {
  local needle="$1"
  shift

  local value
  for value in "$@"; do
    if [[ "$value" == "$needle" ]]; then
      return 0
    fi
  done

  return 1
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

detect_docs_project() {
  local target_dir="$1"

  [[ -f "$target_dir/.markdownlint.json" ]] ||
    [[ -f "$target_dir/.markdownlint.jsonc" ]] ||
    [[ -f "$target_dir/.markdownlint.yaml" ]] ||
    [[ -f "$target_dir/.markdownlint.yml" ]] ||
    [[ -f "$target_dir/.prettierrc" ]] ||
    [[ -f "$target_dir/.prettierrc.json" ]] ||
    [[ -f "$target_dir/.prettierrc.yml" ]] ||
    [[ -f "$target_dir/.prettierrc.yaml" ]] ||
    dir_has_source_suffix "$target_dir" "${DOCS_SUFFIXES[@]}"
}

detect_biome_project() {
  local target_dir="$1"

  [[ -f "$target_dir/biome.json" ]] ||
    [[ -f "$target_dir/biome.jsonc" ]] ||
    dir_has_source_suffix "$target_dir" ".js" ".jsx" ".mjs" ".cjs"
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
  init     Initialize style configs and optionally install the script bundle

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

init_usage() {
  cat <<'EOF'
Usage: style.sh init [--copy|--sync] [--docs] [--biome] [--shell] [--all] [--target DIR] [--force] [--yes] [--dry-run] [DIR]

Options:
  --docs             Initialize markdownlint and Prettier config files
  --biome            Initialize Biome config for JavaScript
  --shell            Initialize ShellCheck installer support
  --all              Initialize docs, Biome and shell tooling
  --copy             Copy the managed style bundle into DIR/scripts/
  --sync             Copy the bundle and prune stale previously managed files
  -t, --target DIR   Target directory
  --force            Overwrite existing files without prompt
  -y, --yes          Keep existing files without prompt
  --dry-run          Show actions without writing files

Defaults:
  Without --copy/--sync, the target defaults to PROJECT_ROOT.
  With --copy/--sync, the target defaults to the current directory.
EOF
}

copy_file_with_policy() {
  local src="$1"
  local dest="$2"
  local force="$3"
  local assume_yes="$4"
  local dry_run="$5"
  local action="create"

  if [[ -e "$dest" ]]; then
    action="overwrite"
    if (( dry_run )); then
      if (( !force && assume_yes )); then
        print_info "[dry-run] Would keep existing file: $dest"
        return 20
      fi
      print_info "[dry-run] Would ${action}: $dest"
      return 20
    fi

    if (( !force )); then
      if (( assume_yes )); then
        print_info "Keeping existing file: $dest"
        return 10
      fi

      local response
      read -r -p "Overwrite existing file ${dest}? [y/N] " response
      if [[ ! "$response" =~ ^[Yy]$ ]]; then
        print_info "Keeping existing file: $dest"
        return 10
      fi
    fi
  fi

  if (( dry_run )); then
    print_info "[dry-run] Would ${action}: $dest"
    return 20
  fi

  mkdir -p "$(dirname "$dest")"
  cp "$src" "$dest"
  if [[ "$action" == "overwrite" ]]; then
    print_info "Overwrote: $dest"
  else
    print_info "Created: $dest"
  fi
  return 0
}

write_bundle_manifest() {
  local bundle_dir="$1"
  local dry_run="$2"
  local manifest_path="${bundle_dir}/${BUNDLE_MANIFEST_FILE}"

  if (( dry_run )); then
    print_info "[dry-run] Would write manifest: $manifest_path"
    return 0
  fi

  mkdir -p "$bundle_dir"
  {
    printf '# tokenhop style bundle (managed by style.sh init)\n'
    local rel_path
    for rel_path in "${BUNDLE_MANAGED_FILES[@]}"; do
      printf '%s\n' "$rel_path"
    done
  } > "$manifest_path"
}

sync_bundle_removals() {
  local bundle_dir="$1"
  local dry_run="$2"
  local manifest_path="${bundle_dir}/${BUNDLE_MANIFEST_FILE}"

  if [[ ! -f "$manifest_path" ]]; then
    return 0
  fi

  local rel_path dest_path
  while IFS= read -r rel_path; do
    [[ -z "$rel_path" ]] && continue
    [[ "$rel_path" == \#* ]] && continue
    if array_contains "$rel_path" "${BUNDLE_MANAGED_FILES[@]}"; then
      continue
    fi

    dest_path="${bundle_dir}/${rel_path}"
    if [[ ! -e "$dest_path" ]]; then
      continue
    fi

    if (( dry_run )); then
      print_info "[dry-run] Would remove stale managed file: $dest_path"
      continue
    fi

    rm -f "$dest_path"
    print_info "Removed stale managed file: $dest_path"
  done < "$manifest_path"
}

install_managed_bundle() {
  local target_dir="$1"
  local sync_mode="$2"
  local force="$3"
  local assume_yes="$4"
  local dry_run="$5"
  local bundle_dir="${target_dir}/${BUNDLE_DEST_DIR_NAME}"
  local exit_code=0

  if (( sync_mode )); then
    sync_bundle_removals "$bundle_dir" "$dry_run"
  fi

  local rel_path src_path dest_path
  local copy_status
  for rel_path in "${BUNDLE_MANAGED_FILES[@]}"; do
    src_path="${SCRIPT_DIR}/${rel_path}"
    dest_path="${bundle_dir}/${rel_path}"

    if [[ ! -f "$src_path" ]]; then
      echo "Managed bundle source missing: $src_path" >&2
      exit 1
    fi

    if copy_file_with_policy "$src_path" "$dest_path" "$force" "$assume_yes" "$dry_run"; then
      copy_status=0
    else
      copy_status=$?
    fi
    case "$copy_status" in
      0|10|20) ;;
      *) exit_code=1 ;;
    esac
  done

  write_bundle_manifest "$bundle_dir" "$dry_run"
  return "$exit_code"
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

run_init_command() {
  local init_docs=0
  local init_biome=0
  local init_shell=0
  local copy_bundle=0
  local sync_bundle=0
  local force=0
  local dry_run=0
  local assume_yes=0
  local target_dir=''
  local target_set=0

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --docs) init_docs=1; shift ;;
      --biome) init_biome=1; shift ;;
      --shell) init_shell=1; shift ;;
      --copy) copy_bundle=1; shift ;;
      --sync) sync_bundle=1; shift ;;
      --all) init_docs=1; init_biome=1; init_shell=1; shift ;;
      -t|--target)
        if [[ $# -lt 2 ]]; then
          echo "Missing value for $1" >&2
          init_usage >&2
          exit 1
        fi
        target_dir="$2"
        target_set=1
        shift 2
        ;;
      --force) force=1; shift ;;
      --dry-run) dry_run=1; shift ;;
      -y|--yes) assume_yes=1; shift ;;
      --help|-h)
        init_usage
        exit 0
        ;;
      *)
        if (( target_set )); then
          echo "Unknown arg for init: $1" >&2
          init_usage >&2
          exit 1
        fi
        target_dir="$1"
        target_set=1
        shift
        ;;
    esac
  done

  if (( copy_bundle && sync_bundle )); then
    echo "Use only one of --copy or --sync." >&2
    init_usage >&2
    exit 1
  fi

  if [[ -z "$target_dir" ]]; then
    if (( copy_bundle || sync_bundle )); then
      target_dir="$PWD"
    else
      target_dir="$PROJECT_ROOT"
    fi
  fi

  local resolved_target
  resolved_target="$(cd "$target_dir" >/dev/null 2>&1 && pwd)" || {
    echo "Target directory does not exist: $target_dir" >&2
    exit 1
  }

  if (( !init_docs && !init_biome && !init_shell )); then
    if detect_docs_project "$resolved_target"; then
      init_docs=1
    fi
    if detect_biome_project "$resolved_target"; then
      init_biome=1
    fi
    if dir_has_source_suffix "$resolved_target" ".sh"; then
      init_shell=1
    fi
  fi

  if (( !init_docs && !init_biome && !init_shell )); then
    print_info "No supported config families detected. Defaulting to docs initialization."
    init_docs=1
  fi

  if (( copy_bundle || sync_bundle )); then
    install_managed_bundle "$resolved_target" "$sync_bundle" "$force" "$assume_yes" "$dry_run"
  fi

  local -a init_args=()
  if (( init_docs )); then
    init_args+=(--docs)
  fi
  if (( init_biome )); then
    init_args+=(--biome)
  fi
  if (( init_shell )); then
    init_args+=(--shell)
  fi
  if (( force )); then
    init_args+=(--force)
  fi
  if (( assume_yes )); then
    init_args+=(--yes)
  fi
  if (( dry_run )); then
    init_args+=(--dry-run)
  fi
  init_args+=(--target "$resolved_target")

  "$SCRIPT_DIR/init-formatters.sh" "${init_args[@]}"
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
    init)
      run_init_command "$@"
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
