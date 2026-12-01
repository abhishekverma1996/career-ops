// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
/** @typedef {import('./_types.js').PortalEntry} PortalEntry */
/**
 * Instahyre provider — Indian tech job board (instahyre.com).
 *
 * Source type: public zero-auth JSON API (the same one the site's own search
 * page calls). Verified live 2026-12:
 *   - Endpoint: https://www.instahyre.com/api/v1/job_search
 *     returns `{ "objects": [...], "meta": { offset, limit, total_count,
 *     total_count_relation: "eq", previous, next } }`.
 *   - Pagination is offset-based via `limit` (default 35) and the API's own
 *     `meta.next` URL; `total_count: 48,650` with relation "eq" (complete
 *     inventory, verified).
 *   - Each object carries: id, title, employer.company_name, locations
 *     (string, comma-separated cities), keywords, public_url (canonical job
 *     page), and for sourced postings `sourced_apply_url` (the employer's own
 *     ATS application link). No description at list level; detail pages embed
 *     a schema.org JobPosting JSON-LD (opt-in enrichment, not fetched by
 *     default).
 *   - robots.txt has no `Crawl-delay` and no `/api` block (checked 2026-12).
 *
 * The API supports server-side filtering: `skills`, `jobLocations`,
 * `job_functions`, `job_type`. `searchKeywords` and `searchLocation` on the
 * entry map to these params. The default scan walks the full inventory via
 * `meta.next` until the API reports no next page (or the page cap is hit).
 *
 * Wire in via a `job_boards:` entry with `provider: instahyre`.
 */

import { coerceId } from './_ids.mjs';
import { fetchTextWithRetry, sleep } from './_http.mjs';
import { markTruncated } from '../lib/board-truncation.mjs';

const ORIGIN = 'https://www.instahyre.com';
const TRUSTED_HOST = 'www.instahyre.com';
const SEARCH_PATH = '/api/v1/job_search';
const PER_PAGE = 35; // the API's own default limit

// Full inventory ≈ 48,650 jobs / 35 per page ≈ 1,390 pages. The loop stops at
// the API's `meta.next === null`, so a default at the ceiling walks to the true
// end of the board. max_pages on an entry still lowers (or keeps within) the
// ceiling.
const DEFAULT_MAX_PAGES = 2000;
const MAX_PAGES_CAP = 2000; // hard ceiling even for an explicit max_pages
const PAGE_DELAY_MS = 300; // no robots.txt Crawl-delay; light polite pacing

/** @param {string} url */
function assertInstahyreUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`instahyre: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`instahyre: URL must use HTTPS: ${url}`);
  }
  if (parsed.hostname !== TRUSTED_HOST) {
    throw new Error(`instahyre: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_HOST}`);
  }
  return url;
}

/** Resolve the page cap: a positive integer `max_pages` on the entry, capped.
 * @param {PortalEntry} [entry]
 */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (typeof v === 'number' && Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES_CAP);
  return DEFAULT_MAX_PAGES;
}

/** @param {number} offset */
function listingUrl(offset) {
  return `${ORIGIN}${SEARCH_PATH}?offset=${offset}&limit=${PER_PAGE}`;
}

/**
 * Build the search URL for an entry. `searchKeywords` maps to the API's
 * `skills` param, `searchLocation` to `jobLocations`. Both are passed as query
 * params (the API's own filter shapes).
 *
 * @param {PortalEntry & { searchKeywords?: string, searchLocation?: string }} [entry]
 * @returns {string}
 */
export function searchUrl(entry) {
  const params = new URLSearchParams({ offset: '0', limit: String(PER_PAGE) });
  const kw = String(entry?.searchKeywords ?? '').trim();
  if (kw) params.set('skills', kw);
  const loc = String(entry?.searchLocation ?? '').trim();
  if (loc) params.set('jobLocations', loc);
  return `${ORIGIN}${SEARCH_PATH}?${params.toString()}`;
}

/**
 * Normalize one API job object into a Job row. Returns null when the object is
 * missing an id, title, employer, canonical URL, or the canonical URL is not a
 * trusted host. The list carries no description or salary, so neither is set.
 *
 * @param {any} o
 * @returns {null | {id: string, listingIdentity?: {ats_provider: string,
 *   board_slug: string, posting_id: string}, title: string, company: string,
 *   location: string, locations: string[], url: string}}
 */
export function parseJob(o) {
  if (!o || typeof o !== 'object') return null;
  const id = o.id ?? o.jobId;
  if (id === undefined || id === null) return null;
  const title = typeof o.title === 'string' ? o.title.trim() : '';
  if (!title) return null;
  const company = typeof o.employer?.company_name === 'string' ? o.employer.company_name.trim() : '';
  if (!company) return null;
  const publicUrl = typeof o.public_url === 'string' ? o.public_url.trim() : '';
  if (!publicUrl) return null;
  const url = assertInstahyreUrl(publicUrl);

  const rawCities = typeof o.locations === 'string' ? o.locations : '';
  const locations = rawCities.split(',').map((/** @type {string} */ s) => s.trim()).filter(Boolean);

  return {
    id: coerceId(String(id)) ?? '',
    title,
    company,
    location: locations[0] ?? '',
    locations,
    listingIdentity: { ats_provider: 'instahyre', board_slug: 'job_search', posting_id: String(id) },
    url,
  };
}

/**
 * Parse one `/api/v1/job_search` payload.
 *
 * @param {string} json
 * @param {string} pageUrl
 * @returns {{rows: Array<NonNullable<ReturnType<typeof parseJob>>>, rawCount: number, next: string | null}}
 */
export function parseJobsPayload(json, pageUrl) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error(`instahyre: non-JSON payload at ${pageUrl}`);
  }
  const objects = data?.objects;
  if (!Array.isArray(objects)) {
    throw new Error(`instahyre: unexpected payload at ${pageUrl} — missing objects array`);
  }
  const rows = [];
  for (const o of objects) {
    const row = parseJob(o);
    if (row) rows.push(row);
  }
  const next = typeof data?.meta?.next === 'string' ? data.meta.next : null;
  return { rows, rawCount: objects.length, next };
}

/**
 * @type {Provider}
 */
export default {
  id: 'instahyre',

  detect(entry) {
    /** @type {PortalEntry} */
    const e = entry;
    const probe = e?.careers_url || e?.api || '';
    if (!probe) return null;
    let parsed;
    try {
      parsed = new URL(probe);
    } catch {
      return null;
    }
    // Exact host, or a real subdomain. A hostname-suffix spoof like
    // instahyre.com.evil.example must not match.
    const host = parsed.hostname.toLowerCase();
    if (host !== TRUSTED_HOST && !host.endsWith(`.${TRUSTED_HOST}`)) return null;
    return { url: listingUrl(0) };
  },

  async fetch(entry, ctx) {
    const entryMax = resolveMaxPages(entry);
    const ctxMax = typeof ctx?.maxPages === 'number' && ctx.maxPages > 0 ? ctx.maxPages : Infinity;
    const pages = Math.min(entryMax, ctxMax);
    const jobs = [];
    let next = searchUrl(entry);
    let stoppedAtEnd = false;

    for (let page = 1; page <= pages; page++) {
      const url = next.startsWith('/') ? `${ORIGIN}${next}` : next;
      const json = await fetchTextWithRetry(ctx, url, { redirect: 'error' });
      const { rows, next: nextPage } = parseJobsPayload(json, url);
      jobs.push(...rows);
      if (!nextPage) {
        stoppedAtEnd = true; // API reports no further page — end of the board
        break;
      }
      next = nextPage;
      if (page < pages) await sleep(PAGE_DELAY_MS, ctx);
    }

    // Truncation is real only when the page ceiling stopped us with more board
    // available; reaching the API's end is a complete scan.
    if (!stoppedAtEnd && pages === entryMax && pages >= MAX_PAGES_CAP) {
      console.warn(
        `⚠️  instahyre: ${entry?.name ?? ''} truncated at max_pages=${pages} (${jobs.length} jobs) — raise max_pages or narrow with searchKeywords/searchLocation`,
      );
      markTruncated(jobs, 'page-cap', { fetched: jobs.length });
    }

    return /** @type {import('./_types.js').Job[]} */ (jobs);
  },
};
