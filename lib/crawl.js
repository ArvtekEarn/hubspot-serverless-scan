'use strict';
// Public-site check: which live pages (and their JS) still call /_hcms/api/. Reads only public pages
// listed in the site's sitemap, honours robots.txt Disallow rules, one request at a time with a pause.

const UA = 'hubspot-serverless-move/0.1 (+checks pages for /_hcms/api/ calls before the 1 Feb 2027 HubSpot sunset)';

async function get(url, fetchImpl, meta) {
  const res = await fetchImpl(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xml,application/javascript,*/*' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  if (meta && res.headers && typeof res.headers.get === 'function') {
    const hub = res.headers.get('x-hs-hub-id') || res.headers.get('x-hs-portal-id');
    if (hub && !meta.hubId) meta.hubId = hub;
  }
  return res.text();
}

function parseRobots(txt) {
  const rules = [];
  let applies = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const k = m[1].toLowerCase();
    if (k === 'user-agent') applies = m[2] === '*' || /hubspot-serverless-move/i.test(m[2]);
    else if (applies && k === 'disallow' && m[2]) rules.push(m[2]);
  }
  return (u) => { const p = new URL(u).pathname; return !rules.some((r) => p.startsWith(r)); };
}

function extractLocs(xml) { return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&')); }

function extractScripts(html, base) {
  const out = [];
  for (const m of html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)) {
    try {
      const u = new URL(m[1], base);
      const sameSite = u.host === new URL(base).host;
      const hubspotCdn = /hubspotusercontent|hs-sites|hubfs|hs-fs|hubspot\.net$/.test(u.host) || /\/hubfs\/|\/hs-fs\//.test(u.pathname);
      if ((sameSite || hubspotCdn) && !/\/hs\/hsstatic\/|js\.hs-scripts|js\.hsforms|js\.hs-analytics|js\.hs-banner|js\.usemessages/.test(u.href)) out.push(u.href);
    } catch { /* ignore */ }
  }
  return out;
}

function findRefs(text) {
  return [...new Set([...text.matchAll(/_hcms\/api\/([A-Za-z0-9_\-./@]*)/g)].map((m) => m[1].replace(/\/+$/, '') || '(dynamic)'))];
}

async function crawl(site, opts = {}) {
  const fetchImpl = opts.fetch || globalThis.fetch;
  const max = opts.max || 200;
  const pause = opts.pauseMs === undefined ? 300 : opts.pauseMs;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const base = new URL(site.startsWith('http') ? site : `https://${site}`);
  let allowed = () => true;
  try { allowed = parseRobots(await get(new URL('/robots.txt', base).href, fetchImpl)); } catch { /* no robots.txt */ }
  let pages = [];
  const queue = [new URL('/sitemap.xml', base).href];
  const seenMaps = new Set();
  while (queue.length && pages.length < max) {
    const sm = queue.shift();
    if (seenMaps.has(sm)) continue;
    seenMaps.add(sm);
    try {
      const xml = await get(sm, fetchImpl);
      for (const loc of extractLocs(xml)) {
        if (/\.xml(\?|$)/.test(loc)) queue.push(loc);
        else if (new URL(loc).host === base.host) pages.push(loc);
      }
    } catch { /* missing sitemap */ }
  }
  if (!pages.length) pages = [base.href];
  pages = [...new Set(pages)].filter(allowed).slice(0, max);
  const scriptsSeen = new Map();
  const hits = [];
  const errors = [];
  const meta = { hubId: null };
  for (const page of pages) {
    try {
      const html = await get(page, fetchImpl, meta);
      for (const ref of findRefs(html)) hits.push({ page, endpoint: ref, where: 'page HTML' });
      for (const js of extractScripts(html, page)) {
        if (!scriptsSeen.has(js)) {
          try { scriptsSeen.set(js, findRefs(await get(js, fetchImpl))); } catch (e) { scriptsSeen.set(js, []); errors.push(String(e.message || e)); }
          if (pause) await sleep(pause);
        }
        for (const ref of scriptsSeen.get(js)) hits.push({ page, endpoint: ref, where: js });
      }
    } catch (e) { errors.push(String(e.message || e)); }
    if (pause) await sleep(pause);
  }
  const byEndpoint = {};
  for (const h of hits) (byEndpoint[h.endpoint] = byEndpoint[h.endpoint] || new Set()).add(h.page);
  return { site: base.href, hubspotHubId: meta.hubId, pagesChecked: pages.length, scriptsChecked: scriptsSeen.size, hits, byEndpoint: Object.fromEntries(Object.entries(byEndpoint).map(([k, v]) => [k, [...v]])), errors };
}

module.exports = { crawl, parseRobots, extractLocs, extractScripts, findRefs };
