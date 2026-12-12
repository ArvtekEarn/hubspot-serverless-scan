# hubspot-serverless-scan

**HubSpot turns off design manager serverless functions on 1 February 2027.** Every request to `/_hcms/api/...`
on a HubSpot CMS site fails from then on (they have been read-only since 17 Nov 2026). Forms, calculators, gated
content and HubDB tools built on them stop working, and HubSpot "can't migrate your functions automatically".
Source: [HubSpot changelog](https://developers.hubspot.com/changelog/sunsetting-design-manager-serverless-functions-and-older-node.js-runtimes-for-custom-code-actions).

This free tool tells you, in a minute, whether a site is affected and what has to move.

## 1. Which live pages still call `/_hcms/api/`

```
npx github:ArvtekEarn/hubspot-serverless-scan scan www.client-site.com
```

Reads the site's `sitemap.xml` (and nested sitemaps), each page, and the HubSpot-hosted JavaScript the pages load,
and lists every `/_hcms/api/<endpoint>` call with the pages that make it. Honours `robots.txt`, one request at a
time, public pages only. It also says whether the site is on HubSpot CMS (hub ID from the `x-hs-hub-id` header).
`--max 500` for big sites, `--out ./report` to save `CRAWL.md` and `crawl.json`.

**No Node.js?** Open the site in Chrome or Firefox, open DevTools (F12) → Console, paste
[`browser/scan-console.js`](browser/scan-console.js), press Enter. Same check, from your browser, on that site.

Why not a web page where you paste a URL? Browsers block a page on one site from reading another site's pages
(CORS), and HubSpot pages and sitemaps don't allow it. A command line tool, or a snippet run on the site itself,
can read them; a hosted page could only do it through a proxy server, which we don't run.

## 2. Inventory of a design manager backup

```
hs cms fetch / ./dm-backup        # HubSpot CLI, read-only
npx github:ArvtekEarn/hubspot-serverless-scan inventory ./dm-backup
```

Every endpoint (old → new URL `/hs/serverless/<same path>`), secrets, environment values, packages, and what
breaks on the new platform: dead HubSpot API keys (sunset 2022), hard-coded tokens, duplicate paths,
`context.query`, `context.secrets`, empty-body checks, preloaded `axios`. Every caller (file:line), including URLs
kept in a variable or a base path, and an **HTTP method check**: the method each caller really sends against the
methods in `serverless.json` (missing `"method"` means GET), so the new `methods` list doesn't cause 405s.

## Then: the move itself

The **pack** does the rest in one command (`plan`): a ready developer project (platform 2026.09, Node 24) that
runs your original functions unchanged at `/hs/serverless/`, rewritten copies of every caller, a step-by-step
PLAN.md, and a local runner to compare responses before uploading. $49 per agency, unlimited client portals:
https://arvtek.gumroad.com/l/hubspot-serverless-move

MIT licence. Nothing is sent anywhere; no account needed.
