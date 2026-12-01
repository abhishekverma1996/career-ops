// tests/providers/instahyre.test.mjs — direct provider-contract tests.
// Covers the id/detect/fetch contract scan.mjs calls, and the pure parse
// helpers (searchUrl, parseJob, parseJobsPayload) on inline fixtures, so no
// network is needed for the unit path.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — instahyre');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/instahyre.mjs')).href);
  const instahyre = mod.default;

  if (instahyre.id === 'instahyre') pass('instahyre.id is "instahyre"');
  else fail(`instahyre.id is ${JSON.stringify(instahyre.id)}`);

  // detect() — positive: an instahyre.com careers URL.
  const hit = instahyre.detect({ name: 'X', careers_url: 'https://www.instahyre.com/jobs/' });
  if (hit && hit.url === 'https://www.instahyre.com/api/v1/job_search?offset=0&limit=35') {
    pass('instahyre.detect() resolves an instahyre.com careers_url to the job_search API');
  } else {
    fail(`instahyre.detect() returned ${JSON.stringify(hit)}`);
  }

  // detect() — negative: non-instahyre host.
  if (instahyre.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('instahyre.detect() returns null for a non-instahyre careers_url');
  } else {
    fail('instahyre.detect() should return null for non-instahyre URLs');
  }

  // detect() — spoof: hostname suffix must not match.
  if (instahyre.detect({ name: 'X', careers_url: 'https://www.instahyre.com.evil.example/jobs' }) === null) {
    pass('instahyre.detect() rejects a hostname-suffix spoof');
  } else {
    fail('instahyre.detect() must NOT detect hostname-suffix spoofs');
  }

  // searchUrl() — default, keyword, location, combined.
  if (mod.searchUrl({}) === 'https://www.instahyre.com/api/v1/job_search?offset=0&limit=35') {
    pass('searchUrl() returns the bare search URL for a full-board entry');
  } else {
    fail(`searchUrl({}) returned ${mod.searchUrl({})}`);
  }
  const kw = mod.searchUrl({ searchKeywords: 'DevOps' });
  if (kw.includes('skills=DevOps')) {
    pass('searchUrl() maps searchKeywords to the skills param');
  } else {
    fail(`searchUrl(keyword) returned ${kw}`);
  }
  const kwh = mod.searchUrl({ searchKeywords: 'DevOps', searchLocation: 'Pune' });
  if (kwh.includes('skills=DevOps') && kwh.includes('jobLocations=Pune')) {
    pass('searchUrl() combines skills + jobLocations params');
  } else {
    fail(`searchUrl(kw+loc) returned ${kwh}`);
  }

  // parseJob() — a minimal API object fixture (fields the live API carries).
  const obj = {
    id: 509065,
    title: 'DevOps',
    employer: { company_name: 'Zensar' },
    locations: 'Pune',
    public_url: 'https://www.instahyre.com/job-509065-devops-at-zensar-pune/',
  };
  const row = mod.parseJob(obj);
  if (row && row.title === 'DevOps' && row.company === 'Zensar' && row.location === 'Pune' && row.locations.length === 1) {
    pass('parseJob extracts title/company/location from an API object');
  } else {
    fail(`parseJob returned ${JSON.stringify(row)}`);
  }
  if (row && row.listingIdentity?.ats_provider === 'instahyre' && row.listingIdentity?.posting_id === '509065' && row.listingIdentity?.board_slug === 'job_search') {
    pass('parseJob sets listingIdentity object from the API id');
  } else {
    fail(`parseJob listingIdentity is ${JSON.stringify(row?.listingIdentity)}`);
  }
  if (row && row.url === 'https://www.instahyre.com/job-509065-devops-at-zensar-pune/') {
    pass('parseJob keeps the canonical public_url host-locked');
  } else {
    fail(`parseJob url is ${JSON.stringify(row?.url)}`);
  }
  // multi-city locations split.
  const multi = mod.parseJob({ id: 1, title: 'T', employer: { company_name: 'C' }, locations: 'Bangalore,Mumbai', public_url: 'https://www.instahyre.com/job-1-t-at-c/' });
  if (multi && multi.locations.length === 2 && multi.location === 'Bangalore') {
    pass('parseJob splits comma-separated locations');
  } else {
    fail(`parseJob multi-location returned ${JSON.stringify(multi?.locations)}`);
  }
  // missing employer → null.
  if (mod.parseJob({ id: 1, title: 'T', locations: 'Pune', public_url: 'https://www.instahyre.com/job-1-t-at-x/' }) === null) {
    pass('parseJob returns null when the employer is missing');
  } else {
    fail('parseJob should return null without an employer');
  }
  // missing title → null.
  if (mod.parseJob({ id: 1, employer: { company_name: 'C' }, locations: 'Pune', public_url: 'https://www.instahyre.com/job-1-at-c/' }) === null) {
    pass('parseJob returns null when the title is missing');
  } else {
    fail('parseJob should return null without a title');
  }
  // off-host public_url → throws.
  let threw = false;
  try {
    mod.parseJob({ id: 1, title: 'T', employer: { company_name: 'C' }, locations: 'Pune', public_url: 'https://evil.example/job' });
  } catch {
    threw = true;
  }
  if (threw) pass('parseJob rejects an off-host public_url');
  else fail('parseJob must reject off-host URLs');

  // parseJobsPayload — { rows, rawCount, next } shape.
  const payload = JSON.stringify({
    objects: [obj, { ...obj, id: 509066, public_url: 'https://www.instahyre.com/job-509066-devops-at-zensar-pune/' }],
    meta: { offset: 0, limit: 35, total_count: 48650, total_count_relation: 'eq', next: '/api/v1/job_search?limit=35&offset=35' },
  });
  const parsed = mod.parseJobsPayload(payload, 'https://www.instahyre.com/api/v1/job_search?offset=0&limit=35');
  if (parsed.rows.length === 2 && parsed.rawCount === 2 && parsed.next === '/api/v1/job_search?limit=35&offset=35') {
    pass('parseJobsPayload parses two objects and forwards meta.next');
  } else {
    fail(`parseJobsPayload returned ${JSON.stringify(parsed)}`);
  }

  const endPayload = JSON.stringify({ objects: [obj], meta: { next: null } });
  const endParsed = mod.parseJobsPayload(endPayload, 'u');
  if (endParsed.next === null) pass('parseJobsPayload exposes next:null at the end of the board');
  else fail(`parseJobsPayload end next=${JSON.stringify(endParsed.next)}`);

  const emptyPayload = JSON.stringify({ objects: [], meta: { next: null } });
  const emptyParsed = mod.parseJobsPayload(emptyPayload, 'u');
  if (emptyParsed.rows.length === 0 && emptyParsed.rawCount === 0) pass('parseJobsPayload returns empty rows/rawCount for an empty page');
  else fail(`parseJobsPayload empty returned ${JSON.stringify(emptyParsed)}`);

  // fetch() — offline stub-context contract test.
  // Page 1 returns two jobs + meta.next; page 2 returns one job + next:null,
  // so the walk stops at the API's end. Verify URLs, redirect:"error", pacing.
  const fetchedUrls = [];
  const sleepCalls = [];
  const stubCtx = {
    maxPages: 10,
    fetchText: async (url, opts) => {
      fetchedUrls.push({ url, opts });
      if (url.includes('offset=35')) {
        return JSON.stringify({
          objects: [{ ...obj, id: 1, public_url: 'https://www.instahyre.com/job-1-x-at-zensar/' }],
          meta: { next: null },
        });
      }
      return JSON.stringify({
        objects: [obj, { ...obj, id: 2, public_url: 'https://www.instahyre.com/job-2-x-at-zensar/' }],
        meta: { next: '/api/v1/job_search?limit=35&offset=35' },
      });
    },
    sleep: async (ms) => { sleepCalls.push(ms); },
  };
  const fetched = await instahyre.fetch({}, stubCtx);
  if (fetched.length === 3) {
    pass('fetch() walks the API pages and stops at the end');
  } else {
    fail(`fetch() returned ${fetched.length} rows`);
  }
  const reqUrls = fetchedUrls.map((r) => r.url);
  if (reqUrls.length === 2 && reqUrls[0].includes('offset=0') && reqUrls[1].includes('offset=35')) {
    pass('fetch() follows meta.next from offset=0 to offset=35');
  } else {
    fail(`fetch() requested ${JSON.stringify(reqUrls)}`);
  }
  if (fetchedUrls.every((r) => r.opts && r.opts.redirect === 'error')) {
    pass('fetch() uses redirect:"error" on every page request');
  } else {
    fail('fetch() must request with redirect:"error"');
  }
  if (sleepCalls.length === 1 && sleepCalls[0] === 300) {
    pass('fetch() paces 300 ms between the pages');
  } else {
    fail(`fetch() sleep calls ${JSON.stringify(sleepCalls)}`);
  }

  // fetch() — malformed envelope must reject.
  let rejected = false;
  try {
    await instahyre.fetch({}, {
      maxPages: 2,
      fetchText: async () => 'not json at all',
      sleep: async () => {},
    });
  } catch {
    rejected = true;
  }
  if (rejected) pass('fetch() rejects a malformed response envelope');
  else fail('fetch() must reject a malformed envelope instead of returning zero jobs');
} catch (e) {
  fail(`instahyre provider import or assertion crashed: ${e?.stack || e}`);
}
