'use strict';
const { mdEscape } = require('./util');
const { bestEndpoint } = require('./methods');

const ORDER = { blocker: 0, warn: 1, shimmed: 2, info: 3 };
const VERDICT = { sure: 'sure', default: 'GET by default', unsure: '**check**', mismatch: '**mismatch**' };

function methodCell(e) {
  const v = e.methodVerdict ? ` (${VERDICT[e.methodVerdict]})` : '';
  const seen = e.callerMethods && e.callerMethods.length ? `; callers: ${e.callerMethods.join(', ')}` : '';
  return `${e.methods.join(', ')}${v}${seen}`;
}

function inventoryMarkdown(inv, callers, conv, orphans) {
  const eps = inv.folders.flatMap((f) => f.endpoints.map((e) => ({ ...e, folder: f.rel })));
  const blockers = eps.filter((e) => e.flags.some((f) => f.level === 'blocker'));
  const days = Math.ceil((Date.UTC(2027, 1, 1) - Date.now()) / 864e5);
  const L = [];
  L.push('# Serverless function move: inventory and plan', '');
  L.push(`Design manager functions stop on **1 Feb 2027**${days > 0 ? ` (${days} days left)` : ' (already off)'}. Source: [HubSpot changelog](https://developers.hubspot.com/changelog/sunsetting-design-manager-serverless-functions-and-older-node.js-runtimes-for-custom-code-actions).`, '');
  L.push(`- Function folders: **${inv.folders.length}**, endpoints: **${eps.length}**, with a blocker: **${blockers.length}**`);
  if (callers) L.push(`- Callers in code: **${callers.literal.length}** literal \`_hcms/api\` references in ${new Set(callers.literal.map((c) => c.file)).size} files, **${callers.suspects.length}** suspects (path built at runtime) — ${callers.scanned} files scanned`);
  const errs = inv.folders.filter((f) => f.error);
  if (eps.some((e) => e.methodVerdict)) {
    const n = (v) => eps.filter((e) => e.methodVerdict === v).length;
    L.push(`- HTTP methods: **${n('sure')}** confirmed by serverless.json and callers, **${n('default')}** GET by default (no "method" in serverless.json), **${n('unsure')}** to check (a caller's method could not be read), **${n('mismatch')}** where a caller sends an undeclared method`);
  }
  if (errs.length) L.push(`- Folders that could not be read: ${errs.map((f) => `\`${f.rel}\` (${f.error})`).join('; ')}`);
  L.push('');
  L.push('## Endpoints', '', '| # | Old → new | Methods | Folder / file | Secrets | Env | Packages | Callers | Status |', '|---|---|---|---|---|---|---|---|---|');
  const allPaths = eps.map((x) => x.path);
  eps.forEach((e, i) => {
    const nCallers = callers ? callers.literal.filter((c) => !c.definition && bestEndpoint(c.endpoint, allPaths) === e.path).length : '–';
    const status = e.flags.some((f) => f.level === 'blocker') ? '**blocker**' : e.flags.some((f) => f.level === 'warn') ? 'check' : 'ready';
    L.push(`| ${i + 1} | \`${e.oldUrl}\` → \`${e.newUrl}\` | ${methodCell(e)} | ${mdEscape(e.folder)}/${mdEscape(e.file || '?')} | ${e.secrets.join(', ') || '–'} | ${Object.keys(e.env).join(', ') || '–'} | ${e.packages.join(', ') || '–'} | ${nCallers} | ${status} |`);
  });
  L.push('', '## What to look at, per endpoint', '');
  for (const e of eps) {
    if (!e.flags.length) continue;
    L.push(`**${e.path}**`);
    for (const f of [...e.flags].sort((a, b) => ORDER[a.level] - ORDER[b.level])) L.push(`- ${f.level.toUpperCase()}: ${f.msg}`);
    L.push('');
  }
  if (callers) {
    L.push('## Callers to switch to `/hs/serverless/`', '');
    if (!callers.literal.length) L.push('None found in the backup. Also check: page head/footer HTML (`--pages` with a CMS pages export), site settings header/footer HTML, external sites that call your domain.', '');
    for (const c of callers.literal) L.push(`- \`${c.file}:${c.line}\` → \`${c.endpoint || '?'}\` ${c.method ? `${c.method} (${c.how})` : `method ? (${c.how})`} — \`${mdEscape(c.text)}\``);
    if (orphans && orphans.length) {
      L.push('', '### Callers to endpoints that are not in this backup', '', 'Dead code, an endpoint in another portal, or a function deleted earlier: these calls fail today already, or come from elsewhere.', '');
      for (const c of orphans) L.push(`- \`${c.file}:${c.line}\` → \`${c.endpoint}\` — \`${mdEscape(c.text)}\``);
    }
    if (callers.suspects.length) {
      L.push('', '### Suspects (endpoint name without the `_hcms/api` prefix: maybe a path built at runtime)', '');
      for (const c of callers.suspects) L.push(`- \`${c.file}:${c.line}\` → \`${c.endpoint}\`? — \`${mdEscape(c.text)}\``);
    }
    L.push('');
  }
  if (conv) {
    L.push('## Converted project', '');
    L.push('Every endpoint keeps its path; only the prefix changes. Your original code is copied unchanged and wrapped by `_legacy-adapter.js` (sendResponse → return, `context.secrets` → `process.env`, empty body, `x-client-ip`, environment values).', '');
    L.push(`Dependencies declared: ${Object.entries(conv.deps).map(([k, v]) => `\`${k}@${v}\``).join(', ') || 'none'}.`, '');
  }
  L.push('## Steps (about 1 h for a small account)', '');
  L.push('1. `cd <out>/project && hs project upload --skip-auto-deploy` (check the build passes), then `hs project deploy`.');
  if (conv && conv.secrets.length) L.push(`2. Secrets: existing ones are reused (\`hs secret list\`); add missing ones with \`hs secret add NAME\` (${conv.secrets.join(', ')}).`);
  L.push('3. Test each new URL with the same request as before (`curl https://<your-domain>/hs/serverless/<path>`), compare with the old response.');
  L.push('4. Switch callers one at a time: upload the rewritten files (`<out>/rewritten/`) with `hs cms upload`, test the page, keep the backup for rollback.');
  L.push('5. After 1 Feb 2027, `/_hcms/api/` returns errors: re-run the crawl to confirm no live page still calls it.');
  return L.join('\n') + '\n';
}

function crawlMarkdown(r) {
  const L = ['# Live pages still calling `/_hcms/api/`', '', `Site: ${r.site} — ${r.pagesChecked} pages and ${r.scriptsChecked} scripts checked on ${new Date().toISOString().slice(0, 10)}.`, ''];
  L.push(r.hubspotHubId ? `HubSpot CMS site (hub ID ${r.hubspotHubId}, from the \`x-hs-hub-id\` header).` : 'No HubSpot hub ID header seen: the site may not be on HubSpot CMS.', '');
  const keys = Object.keys(r.byEndpoint);
  if (!keys.length) L.push('No call found on the pages checked. Pages behind login, forms loaded later, or paths built at runtime can still call it: check the backup too.');
  for (const k of keys) {
    L.push(`## \`/_hcms/api/${k}\` — ${r.byEndpoint[k].length} page(s)`, '');
    for (const p of r.byEndpoint[k].slice(0, 50)) L.push(`- ${p}`);
    if (r.byEndpoint[k].length > 50) L.push(`- … and ${r.byEndpoint[k].length - 50} more`);
    L.push('');
  }
  if (r.errors.length) L.push(`${r.errors.length} fetch errors (first: ${r.errors[0]}).`);
  return L.join('\n') + '\n';
}

module.exports = { inventoryMarkdown, crawlMarkdown };
