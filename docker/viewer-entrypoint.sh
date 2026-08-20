#!/usr/bin/env bash
set -euo pipefail

# Same output tree and project selection as docker/lighthouse-entrypoint.sh and
# docker/aio-checker-entrypoint.sh (LIGHTHOUSE_OUTPUT_ROOT, PROJECT_NAME, skip
# lighthouse/, exclude Original* unless PROJECT_NAME is set, require single match).

OUTPUT_ROOT="${LIGHTHOUSE_OUTPUT_ROOT:-/lighthouse-output}"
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
    echo "viewer: no directory with index.html under ${OUTPUT_ROOT}" >&2
    echo "viewer: build a site into ./output/<project>/ or set PROJECT_NAME in a .env file next to docker-compose.yml" >&2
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
    echo "viewer: every candidate under ${OUTPUT_ROOT} looks like an Original_* bundle (basename contains 'Original', case-insensitive): ${list}" >&2
    echo "viewer: no processed (non-Original) site to serve; set PROJECT_NAME explicitly in a .env file next to docker-compose.yml" >&2
    exit 1
  elif [[ "${m}" -eq 1 ]]; then
    PROJECT="${filtered[0]}"
    echo "viewer: PROJECT_NAME not set; auto-selected main site: ${PROJECT}" >&2
  else
    list=$(printf '%s, ' "${filtered[@]}")
    list="${list%, }"
    echo "viewer: multiple non-Original output projects with index.html: ${list}" >&2
    echo "viewer: set PROJECT_NAME in a .env file next to docker-compose.yml (no compose flags needed)" >&2
    exit 1
  fi
fi

SITE_DIR="${OUTPUT_ROOT}/${PROJECT}"

if [[ ! -d "${SITE_DIR}" ]]; then
  echo "viewer: output project directory does not exist: ${SITE_DIR}" >&2
  echo "viewer: expected host path ./output/${PROJECT}/ (container mount: ./output -> ${OUTPUT_ROOT})" >&2
  exit 2
fi

if [[ ! -f "${SITE_DIR}/index.html" ]]; then
  echo "viewer: missing index.html in ${SITE_DIR}" >&2
  exit 3
fi

# Compilator's server.mjs expects INPUT_DIR to contain exactly one subdirectory with
# index.html (same shape as aio-checker's staging wrap). Symlink the resolved site.
STAGING="$(mktemp -d)"
cleanup() {
  rm -rf "${STAGING}"
}
trap cleanup EXIT

mkdir -p "${STAGING}/wrap"
ln -sfn "${SITE_DIR}" "${STAGING}/wrap/_spyowl_landing"
export INPUT_DIR="${STAGING}/wrap"

export SPYOWL_VIEWER_CONFIG_ROOT="${SPYOWL_VIEWER_CONFIG_ROOT:-/spyowl-viewer-config}"
export PORT="${PORT:-3001}"
export HOST="${HOST:-0.0.0.0}"

if [[ ! -d /compilator ]]; then
  echo "viewer: /compilator is missing — expected from the baked image source (./vendor/compilator) or a bind mount override (compose profile viewer-dev: COMPILATOR_ROOT -> /compilator)" >&2
  exit 4
fi

cd /compilator

if [[ ! -f package.json ]] || [[ ! -f server.mjs ]]; then
  echo "viewer: /compilator must contain package.json and server.mjs (baked vendored source, or a valid Compilator checkout when using profile viewer-dev)" >&2
  exit 5
fi

if [[ ! -d node_modules ]]; then
  echo "viewer: node_modules missing under /compilator; running npm ci (e.g. empty dev bind mount over /compilator)..." >&2
  if ! npm ci --omit=dev --no-audit --no-fund; then
    npm install --omit=dev --no-audit --no-fund
  fi
fi

echo "viewer: serving resolved site ${SITE_DIR} via Compilator (INPUT_DIR=${INPUT_DIR})" >&2
echo "viewer: http://${HOST}:${PORT}/ — config mount (read-only): ${SPYOWL_VIEWER_CONFIG_ROOT}" >&2

# Use exec so node becomes PID1 child under tini and receives signals directly.
exec node server.mjs
