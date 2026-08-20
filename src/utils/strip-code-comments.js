/**
 * Remove CSS `/* *\/` comments while preserving newlines/indent outside comments.
 * Ignores comment-like sequences inside ' and " strings (escape-aware).
 */
export function stripCssComments(input) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < input.length) {
    const c = input[i];
    if (state === 'code') {
      if (c === '/' && input[i + 1] === '*') {
        i += 2;
        while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
          i++;
        }
        i += 2;
        continue;
      }
      if (c === "'") {
        state = 'squote';
        out += c;
        i++;
        continue;
      }
      if (c === '"') {
        state = 'dquote';
        out += c;
        i++;
        continue;
      }
      out += c;
      i++;
    } else if (state === 'squote') {
      out += c;
      if (c === '\\' && i + 1 < input.length) {
        out += input[i + 1];
        i += 2;
        continue;
      }
      if (c === "'") state = 'code';
      i++;
    } else if (state === 'dquote') {
      out += c;
      if (c === '\\' && i + 1 < input.length) {
        out += input[i + 1];
        i += 2;
        continue;
      }
      if (c === '"') state = 'code';
      i++;
    }
  }
  return out;
}

/**
 * Insert newlines between concatenated rule/at-rule blocks so PurgeCSS output stays readable
 * (post-csso one-liner expansion without full beautify).
 */
export function relaxCssBlockSeparators(css) {
  let s = css.trim();
  if (!s) return '';
  s = s.replace(/\}\s*\{/g, '}\n{');
  s = s.replace(/([;}])\s*@/g, '$1\n@');
  return `${s}\n`;
}

/**
 * Strip `/* *\/` from JS without touching quotes or template literals (opaque `…` spans).
 * Conservative: does not remove `//` line comments (needs a JS lexer for correctness near `/`).
 */
export function stripJsBlockCommentsConservative(input) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < input.length) {
    const c = input[i];
    if (state === 'code') {
      if (c === '/' && input[i + 1] === '*') {
        i += 2;
        while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
          i++;
        }
        i += 2;
        continue;
      }
      if (c === "'") {
        state = 'squote';
        out += c;
        i++;
        continue;
      }
      if (c === '"') {
        state = 'dquote';
        out += c;
        i++;
        continue;
      }
      if (c === '`') {
        state = 'template';
        out += c;
        i++;
        continue;
      }
      out += c;
      i++;
    } else if (state === 'squote' || state === 'dquote') {
      const q = state === 'squote' ? "'" : '"';
      out += c;
      if (c === '\\' && i + 1 < input.length) {
        out += input[i + 1];
        i += 2;
        continue;
      }
      if (c === q) state = 'code';
      i++;
    } else if (state === 'template') {
      out += c;
      if (c === '\\' && i + 1 < input.length) {
        out += input[i + 1];
        i += 2;
        continue;
      }
      if (c === '`') state = 'code';
      i++;
    }
  }
  return out;
}
