/** Max length for the full summary string `name: message`. */
const MAX_SUMMARY_LEN = 480;

/** After "Parse Error", only include same-line suffix if it stays small and has no `<`. */
const MAX_PARSE_SUFFIX_LINE = 220;

const PARSE_ERROR_RE = /\bParse Error\b/i;

/**
 * Strip parse-error payloads that repeat the full HTML/CSS document on one line.
 * @param {string} msg
 * @returns {string}
 */
function stripParseErrorPayload(msg) {
  const m = PARSE_ERROR_RE.exec(msg);
  if (!m) return msg;

  const endPhrase = m.index + m[0].length;
  let out = msg.slice(0, endPhrase);
  const rest = msg.slice(endPhrase);
  if (!rest.length) return out;

  const nl = rest.indexOf('\n');
  const firstLine = nl === -1 ? rest : rest.slice(0, nl);
  const hasMoreLines = nl !== -1;

  const safeSuffix =
    firstLine.length > 0 &&
    firstLine.length <= MAX_PARSE_SUFFIX_LINE &&
    !/[<]/.test(firstLine);

  if (safeSuffix) {
    out += firstLine;
    if (!hasMoreLines && out.length === msg.length) return out;
    return `${out} [detail omitted]`;
  }

  return `${out} [detail omitted]`;
}

/**
 * Returns a short, log-safe summary for minifier errors (warnings / report JSON).
 * @param {unknown} err
 * @param {{ kind?: 'html' | 'css' | 'js' }} [options]
 * @returns {string}
 */
export function summarizeMinifyError(err, options = {}) {
  void options.kind;

  const name =
    err != null &&
    typeof err === 'object' &&
    'name' in err &&
    typeof err.name === 'string' &&
    err.name
      ? err.name
      : 'Error';

  const raw =
    err != null && typeof err === 'object' && err !== null && 'message' in err && err.message != null
      ? String(err.message)
      : String(err);

  let message = stripParseErrorPayload(raw);

  let combined = `${name}: ${message}`;
  if (combined.length > MAX_SUMMARY_LEN) {
    combined = `${combined.slice(0, MAX_SUMMARY_LEN - 1)}…`;
  }
  return combined;
}
