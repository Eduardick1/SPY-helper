import postcss from 'postcss';

/**
 * MQ4 range syntax like `(width < 1025px)` is mishandled by csso (can drop whole
 * @media blocks) and by PurgeCSS (can empty @media). Map each `(width < Npx)` to
 * classic `(max-width: (N-1)px)` for integer N. Non-integer N uses `calc(Npx - 1px)`.
 * Run on merged CSS **before** csso minify and PurgeCSS.
 */
const WIDTH_LT_PX = /\(\s*width\s*<\s*(\d+(?:\.\d+)?)\s*px\s*\)/gi;

function replaceWidthLtPx(_, numStr) {
  const n = parseFloat(numStr);
  if (Number.isInteger(n)) {
    return `(max-width: ${n - 1}px)`;
  }
  return `(max-width: calc(${numStr}px - 1px))`;
}

function rewriteMediaParams(params) {
  return params.replace(WIDTH_LT_PX, replaceWidthLtPx);
}

export function rewriteMq4WidthLtPxMedia(css) {
  try {
    const root = postcss.parse(css, { from: undefined });
    root.walkAtRules('media', (rule) => {
      const next = rewriteMediaParams(rule.params);
      if (next !== rule.params) rule.params = next;
    });
    return root.toString();
  } catch {
    return css.replace(WIDTH_LT_PX, replaceWidthLtPx);
  }
}
