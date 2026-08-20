#!/usr/bin/env bash
set -euo pipefail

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
    echo "lighthouse: no directory with index.html under ${OUTPUT_ROOT}" >&2
    echo "lighthouse: build a site into ./output/<project>/ or set PROJECT_NAME in a .env file next to docker-compose.yml" >&2
    exit 1
  fi

  # Prefer processed site: drop directory basenames containing "Original" (case-insensitive).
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
    echo "lighthouse: every candidate under ${OUTPUT_ROOT} looks like an Original_* bundle (basename contains 'Original', case-insensitive): ${list}" >&2
    echo "lighthouse: no processed (non-Original) site to audit; set PROJECT_NAME explicitly in a .env file next to docker-compose.yml" >&2
    exit 1
  elif [[ "${m}" -eq 1 ]]; then
    PROJECT="${filtered[0]}"
    echo "lighthouse: PROJECT_NAME not set; auto-selected main site: ${PROJECT}" >&2
  else
    list=$(printf '%s, ' "${filtered[@]}")
    list="${list%, }"
    echo "lighthouse: multiple non-Original output projects with index.html: ${list}" >&2
    echo "lighthouse: set PROJECT_NAME in a .env file next to docker-compose.yml (no compose flags needed)" >&2
    exit 1
  fi
fi

SITE_DIR="${OUTPUT_ROOT}/${PROJECT}"

if [[ ! -d "${SITE_DIR}" ]]; then
  echo "lighthouse: output project directory does not exist: ${SITE_DIR}" >&2
  echo "lighthouse: expected host path ./output/${PROJECT}/ (container mount: ./output -> ${OUTPUT_ROOT})" >&2
  exit 2
fi

if [[ ! -f "${SITE_DIR}/index.html" ]]; then
  echo "lighthouse: missing index.html in ${SITE_DIR}" >&2
  exit 3
fi

REPORTS_DIR="${OUTPUT_ROOT}/lighthouse"
mkdir -p "${REPORTS_DIR}"

PORT="${LIGHTHOUSE_SERVE_PORT:-8765}"
URL="http://127.0.0.1:${PORT}/"

SERVE_PID=""
cleanup() {
  if [[ -n "${SERVE_PID}" ]] && kill -0 "${SERVE_PID}" 2>/dev/null; then
    kill "${SERVE_PID}" 2>/dev/null || true
    wait "${SERVE_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT

serve -l "${PORT}" "${SITE_DIR}" >/tmp/lighthouse-serve.log 2>&1 &
SERVE_PID=$!

ready=0
for _ in {1..80}; do
  if curl -sf -o /dev/null "${URL}"; then
    ready=1
    break
  fi
  sleep 0.1
done

if [[ "${ready}" -ne 1 ]]; then
  echo "lighthouse: static server did not become ready at ${URL}" >&2
  if [[ -f /tmp/lighthouse-serve.log ]]; then
    cat /tmp/lighthouse-serve.log >&2 || true
  fi
  exit 4
fi

CHROME_PATH="${CHROME_PATH:-/usr/bin/chromium}"
CHROME_FLAGS="--headless=new --no-sandbox --disable-dev-shm-usage --disable-gpu"

report_mobile="${REPORTS_DIR}/lighthouse-report-mobile-${PROJECT}.html"
report_desktop="${REPORTS_DIR}/lighthouse-report-desktop-${PROJECT}.html"

echo "lighthouse: serving ${SITE_DIR} at ${URL}"
echo "lighthouse: mobile audit -> ${report_mobile}"

lighthouse "${URL}" \
  --output=html \
  --output-path="${report_mobile}" \
  --quiet \
  --chrome-path="${CHROME_PATH}" \
  --chrome-flags="${CHROME_FLAGS}"

echo "lighthouse: desktop audit -> ${report_desktop}"

lighthouse "${URL}" \
  --preset=desktop \
  --output=html \
  --output-path="${report_desktop}" \
  --quiet \
  --chrome-path="${CHROME_PATH}" \
  --chrome-flags="${CHROME_FLAGS}"

echo "lighthouse: done. HTML reports: ${report_mobile} , ${report_desktop}"
