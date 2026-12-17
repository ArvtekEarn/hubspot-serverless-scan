// hubspot-serverless-scan, browser version (free, MIT). Paste into the DevTools console while you are ON the
// HubSpot site you want to check (same origin: the browser lets it read that site's sitemap and pages).
// It lists the pages, and the JS files they load, that still call /_hcms/api/ (off on 1 Feb 2027).
// Reads only public pages from /sitemap.xml, honours robots.txt, one request at a time. Sends nothing anywhere.
(async (MAX = 200, PAUSE = 150) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const get = async (u) => { const r = await fetch(u, { credentials: 'omit' }); if (!r.ok) throw new Error(r.status + ' ' + u); return r.text(); };
  const refs = (t) => [...new Set([...t.matchAll(/_hcms\/api\/([A-Za-z0-9_\-./@]*)/g)].map((m) => m[1].replace(/\/+$/, '') || '(dynamic)'))];
  let disallow = [];
  try {
    let on = false;
    for (const raw of (await get('/robots.txt')).split(/\r?\n/)) {
      const m = raw.replace(/#.*/, '').trim().match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
      if (!m) continue;
      if (m[1].toLowerCase() === 'user-agent') on = m[2] === '*';
      else if (on && m[1].toLowerCase() === 'disallow' && m[2]) disallow.push(m[2]);
    }
  } catch (e) { /* no robots.txt */ }
  const allowed = (u) => !disallow.some((d) => new URL(u).pathname.startsWith(d));
  const maps = ['/sitemap.xml'], seen = new Set(), pages = [];
  while (maps.length && pages.length < MAX) {
    const sm = maps.shift(); if (seen.has(sm)) continue; seen.add(sm);
    try {
      for (const m of (await get(sm)).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
        const loc = m[1].replace(/&amp;/g, '&');
        if (/\.xml(\?|$)/.test(loc)) maps.push(loc); else if (new URL(loc).host === location.host) pages.push(loc);
      }
    } catch (e) { /* no sitemap */ }
  }
  const list = [...new Set(pages.length ? pages : [location.href])].filter(allowed).slice(0, MAX);
  const jsCache = new Map(), hits = [];
  console.log(`hubspot-serverless-scan: checking ${list.length} pages on ${location.host} ...`);
  for (const [n, page] of list.entries()) {
    try {
      const html = await get(page);
      for (const r of refs(html)) hits.push({ endpoint: '/_hcms/api/' + r, page, where: 'page HTML' });
      for (const m of html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)) {
        let u; try { u = new URL(m[1], page); } catch (e) { continue; }
        const ours = u.host === location.host || /hubspotusercontent|hubfs|hs-fs|hs-sites/.test(u.host + u.pathname);
        if (!ours || /\/hs\/hsstatic\/|js\.hs-scripts|js\.hsforms|js\.hs-analytics|js\.hs-banner|js\.usemessages/.test(u.href)) continue;
        if (!jsCache.has(u.href)) { try { jsCache.set(u.href, refs(await get(u.href))); } catch (e) { jsCache.set(u.href, []); } await sleep(PAUSE); }
        for (const r of jsCache.get(u.href)) hits.push({ endpoint: '/_hcms/api/' + r, page, where: u.pathname.split('/').pop() });
      }
    } catch (e) { console.warn('skipped', page, e.message); }
    if (n % 20 === 19) console.log(`... ${n + 1}/${list.length}`);
    await sleep(PAUSE);
  }
  const by = {};
  for (const h of hits) (by[h.endpoint] = by[h.endpoint] || new Set()).add(h.page);
  console.log(`Done: ${list.length} pages, ${jsCache.size} scripts. ${Object.keys(by).length ? Object.keys(by).length + ' endpoint(s) still called; these pages break on 1 Feb 2027:' : 'No /_hcms/api/ call found on these pages (pages behind login and paths built at runtime are not covered).'}`);
  if (hits.length) console.table(hits);
  return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, [...v]]));
})();
