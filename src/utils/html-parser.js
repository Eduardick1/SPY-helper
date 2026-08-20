import * as cheerio from 'cheerio';

const DEFAULT_OPTS = {
  decodeEntities: false,
  xmlMode: false,
};

export function loadHtml(html, opts = {}) {
  return cheerio.load(html, { ...DEFAULT_OPTS, ...opts });
}

export function renderHtml($) {
  return $.html();
}
