#!/usr/bin/env bash
set -euo pipefail

# Same output tree and project selection as docker/lighthouse-entrypoint.sh.
# AIO-Checker expects --input to contain exactly one subdirectory with the landing;
# SpyOwl puts index.html at output/<project>/ with many sibling dirs (css, js, …),
# so we symlink that site into a single-child wrapper under a temp dir.

readonly WORKDIR="/app/tools/aio-checker"
readonly OUTPUT_ROOT="${LIGHTHOUSE_OUTPUT_ROOT:-/lighthouse-output}"
readonly SPYOWL_CONFIG="${SPYOWL_CONFIG_ROOT:-/spyowl-config}"

# Checker config: prefer mounted runtime config (host ./config), else legacy output/ (backward compat).
CHECKER_CONFIG_FILE=""
if [[ -f "${SPYOWL_CONFIG}/checker.config.json" ]]; then
  CHECKER_CONFIG_FILE="${SPYOWL_CONFIG}/checker.config.json"
elif [[ -f "${OUTPUT_ROOT}/checker.config.json" ]]; then
  CHECKER_CONFIG_FILE="${OUTPUT_ROOT}/checker.config.json"
fi

cd "${WORKDIR}"

PROJECT="${PROJECT_NAME:-}"

if [[ -z "${PROJECT}" ]]; then
  candidates=()
  while IFS= read -r dir; do
    [[ -z "${dir}" ]] && continue
    base="$(basename "${dir}")"
    [[ "${base}" == "lighthouse" ]] && continue
    [[ -f "${dir}/index.html" ]] || continue
    candidates+=("${base}")
  done < <(find "${OUTPUT_ROOT}" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | LC_ALL=C sort)

  n="${#candidates[@]}"
  if [[ "${n}" -eq 0 ]]; then
    echo "aio-check: no directory with index.html under ${OUTPUT_ROOT}" >&2
    echo "aio-check: build into ./output/<project>/ or set PROJECT_NAME in .env (same as lighthouse service)" >&2
    exit 1
  fi

  filtered=()
  for c in "${candidates[@]}"; do
    lc="${c,,}"
    if [[ "${lc}" != *"original"* ]]; then
      filtered+=("${c}")
    fi
  done

  m="${#filtered[@]}"
  if [[ "${m}" -eq 0 ]]; then
    list=$(printf '%s, ' "${candidates[@]}")
    list="${list%, }"
    echo "aio-check: every candidate looks like Original_* (basename contains 'Original'): ${list}" >&2
    echo "aio-check: set PROJECT_NAME in .env (same as lighthouse)" >&2
    exit 1
  elif [[ "${m}" -eq 1 ]]; then
    PROJECT="${filtered[0]}"
    echo "aio-check: PROJECT_NAME not set; auto-selected (same rules as lighthouse): ${PROJECT}" >&2
  else
    list=$(printf '%s, ' "${filtered[@]}")
    list="${list%, }"
    echo "aio-check: multiple non-Original projects with index.html: ${list}" >&2
    echo "aio-check: set PROJECT_NAME in .env (same as lighthouse)" >&2
    exit 1
  fi
fi

SITE_DIR="${OUTPUT_ROOT}/${PROJECT}"

if [[ ! -d "${SITE_DIR}" ]]; then
  echo "aio-check: output project directory does not exist: ${SITE_DIR}" >&2
  echo "aio-check: expected host path ./output/${PROJECT}/" >&2
  exit 2
fi

if [[ ! -f "${SITE_DIR}/index.html" ]]; then
  echo "aio-check: missing index.html in ${SITE_DIR}" >&2
  exit 3
fi

if [[ "${CHECK_REQUIRE_CHECKER_CONFIG:-0}" == "1" ]] && [[ -z "${CHECKER_CONFIG_FILE}" ]]; then
  echo "aio-check: CHECK_REQUIRE_CHECKER_CONFIG=1 but no checker.config.json found" >&2
  echo "aio-check: add ./config/checker.config.json (mounted at ${SPYOWL_CONFIG}/checker.config.json) or legacy ./output/checker.config.json (mounted at ${OUTPUT_ROOT}/checker.config.json)" >&2
  exit 4
fi

STAGING="$(mktemp -d)"
cleanup() {
  rm -rf "${STAGING}"
}
trap cleanup EXIT

mkdir -p "${STAGING}/wrap"
# Single subdirectory for AIO resolveLandingFolder; target is the same folder Lighthouse serves.
ln -sfn "${SITE_DIR}" "${STAGING}/wrap/_aio_landing"

if [[ -n "${CHECKER_CONFIG_FILE}" ]]; then
  cp "${CHECKER_CONFIG_FILE}" "${STAGING}/checker.config.json"
elif [[ "${CHECK_REQUIRE_CHECKER_CONFIG:-0}" != "1" ]]; then
  echo "aio-check: note: no checker.config.json in ./config/checker.config.json (${SPYOWL_CONFIG}/checker.config.json) or legacy ./output/checker.config.json (${OUTPUT_ROOT}/checker.config.json) — upstream defaults (expectFormMacro false)" >&2
fi

echo "aio-check: AIO --input wraps Lighthouse site dir: ${SITE_DIR}" >&2

if [[ $# -gt 0 && "${1}" == "--" ]]; then
  shift
fi

exec node "${WORKDIR}/test.js" --input "${STAGING}/wrap" "$@"
