#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { inventory } = require('../lib/scan');
const { findCallers } = require('../lib/callers');
const { crossCheckMethods } = require('../lib/methods');
const { crawl } = require('../lib/crawl');
const { inventoryMarkdown, crawlMarkdown } = require('../lib/report');
const { writeFile } = require('../lib/util');

// The free scanner ships without these files; the pack has them. No licence key: see LICENSING.md.
const PACK = fs.existsSync(path.join(__dirname, '..', 'lib', 'convert.js'));
const PKG = require('../package.json');
const PACK_URL = process.env.HSM_PACK_URL || (PKG.config && PKG.config.packUrl) || '';
const PACK_REF = PACK_URL || 'not on sale yet';
const VERSION = PKG.version;

const HELP = `${PACK ? "hs-serverless-move" : "hubspot-serverless-scan"} ${VERSION}${PACK ? '' : ' (free scanner)'}: HubSpot design manager serverless functions stop on 1 Feb 2027

Free:
  scan <site> [--max 200] [--out dir]
      public pages from the sitemap (and the JS they load) that still call /_hcms/api/   (alias: crawl)
  inventory <backup-dir>
      every endpoint, method check, blockers and caller in a design manager backup (\`hs cms fetch / ./dm-backup\`)

Pack${PACK ? '' : ` (not in the free scanner: ${PACK_REF})`}:
  plan <backup-dir> [--out dir] [--name project-name] [--probe]
      <out>/PLAN.md        inventory, method check, blockers, every caller, steps
      <out>/plan.json      the same, machine-readable
      <out>/project/       developer project (platform 2026.09) serving each endpoint at /hs/serverless/<same path>
      <out>/rewritten/     copies of templates/modules/JS with /_hcms/api/ -> /hs/serverless/
      --probe              also add /hs/serverless/hsm-probe/context (shows what the live platform passes; delete after)
  try <project-dir> <path> [--method GET] [--query "a=1&b=2"] [--body '{"x":1}']
      run one converted function on this machine with a HubSpot-shaped context and print the response
`;

function arg(args, name, def) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; }

function needPack(cmd) {
  if (PACK) return false;
  console.error(`\`${cmd}\` is part of the pack (converted project, adapter, rewritten callers, local runner).\nThe free scanner does \`scan\` and \`inventory\`. Pack: ${PACK_REF}`);
  return true;
}

async function main(argv) {
  const [cmd, target, ...rest] = argv;
  if (!cmd || cmd === '-h' || cmd === '--help') { process.stdout.write(HELP); return 0; }
  if (cmd === '--version' || cmd === '-v') { console.log(VERSION); return 0; }
  if (cmd === 'inventory' || cmd === 'plan') {
    if (cmd === 'plan' && needPack(cmd)) return 3;
    if (!target || !fs.existsSync(target)) { console.error(`Backup folder not found: ${target}\n\n${HELP}`); return 2; }
    const inv = inventory(target);
    const eps = inv.folders.flatMap((f) => f.endpoints);
    const callers = findCallers(target, eps);
    const methods = crossCheckMethods(inv, callers);
    if (cmd === 'inventory') {
      process.stdout.write(inventoryMarkdown(inv, callers, null, methods.orphans));
      if (!PACK) process.stdout.write(`\nNext: \`plan\` writes the converted project and the rewritten callers in one go (pack: ${PACK_REF}).\n`);
      return eps.length ? 0 : 1;
    }
    const { convert } = require('../lib/convert');
    const { rewriteCallers } = require('../lib/rewrite');
    const out = arg(rest, '--out', './serverless-move');
    if (!eps.length) { console.error('No `*.functions` folder with a serverless.json found in the backup. Nothing to move.'); return 1; }
    const conv = convert(inv, path.join(out, 'project'), { name: arg(rest, '--name'), probe: rest.includes('--probe') });
    const rewritten = rewriteCallers(target, callers.literal, path.join(out, 'rewritten'));
    writeFile(path.join(out, 'PLAN.md'), inventoryMarkdown(inv, callers, conv, methods.orphans));
    writeFile(path.join(out, 'plan.json'), JSON.stringify({
      generated: new Date().toISOString(),
      tool: `hs-serverless-move ${VERSION}`,
      endpoints: inv.folders.flatMap((f) => f.endpoints.map((e) => ({ folder: f.rel, path: e.path, oldUrl: e.oldUrl, newUrl: e.newUrl, methods: e.methods, methodDeclared: e.methodDeclared, methodVerdict: e.methodVerdict, callerMethods: e.callerMethods, file: e.file, secrets: e.secrets, env: Object.keys(e.env), packages: e.packages, flags: e.flags }))),
      methods, orphanCallers: methods.orphans, callers, rewritten, dependencies: conv.deps,
    }, null, 2));
    const blockers = eps.filter((e) => e.flags.some((f) => f.level === 'blocker')).length;
    const unsure = eps.filter((e) => e.methodVerdict === 'unsure' || e.methodVerdict === 'mismatch').length;
    console.log(`${eps.length} endpoints (${blockers} with a blocker, ${unsure} with a method to check), ${callers.literal.length} callers in ${rewritten.length} files rewritten, ${callers.suspects.length} suspects.\nRead ${path.join(out, 'PLAN.md')}`);
    return 0;
  }
  if (cmd === 'try') {
    if (needPack(cmd)) return 3;
    const ep = rest[0];
    if (!target || !ep) { console.error(HELP); return 2; }
    const { runLocal } = require('../lib/local-run');
    const r = await runLocal(target, ep, { method: arg(rest, '--method', 'GET'), query: arg(rest, '--query', ''), body: arg(rest, '--body') });
    console.log(JSON.stringify(r.response, null, 2));
    if (r.note) console.error(r.note);
    return 0;
  }
  if (cmd === 'crawl' || cmd === 'scan') {
    if (!target) { console.error(HELP); return 2; }
    const r = await crawl(target, { max: Number(arg(rest, '--max', 200)) });
    const md = crawlMarkdown(r);
    const out = arg(rest, '--out');
    if (out) { writeFile(path.join(out, 'CRAWL.md'), md); writeFile(path.join(out, 'crawl.json'), JSON.stringify(r, null, 2)); }
    process.stdout.write(md);
    if (Object.keys(r.byEndpoint).length && !PACK) process.stdout.write(`\nThese pages break on 1 Feb 2027. Next: \`inventory\` on a design manager backup lists every endpoint and caller to move.${PACK_URL ? ` One-command fix: ${PACK_URL}` : ''}\n`);
    return 0;
  }
  console.error(`Unknown command: ${cmd}\n\n${HELP}`);
  return 2;
}

if (require.main === module) process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); throw e; });
if (require.main === module) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(e.message || e); process.exitCode = 1; });
module.exports = { main };
