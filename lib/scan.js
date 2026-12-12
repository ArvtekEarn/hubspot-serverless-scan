'use strict';
const fs = require('fs');
const path = require('path');
const { parseLooseJson, walk } = require('./util');

const PRELOADED = ['axios', 'request', '@hubspot/api-client'];
const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** Every `*.functions` folder under the backup root (output of `hs cms fetch / ./dm-backup`). */
function findFunctionFolders(root) {
  return walk(root, { dirs: true }).filter((d) => d.endsWith('.functions') && fs.existsSync(path.join(d, 'serverless.json')));
}

function normMethods(m) {
  const list = (Array.isArray(m) ? m : [m || 'GET']).map((x) => String(x).toUpperCase().trim()).filter(Boolean);
  return [...new Set(list)];
}

/** Static checks on one function file: what will break or behave differently on the new platform. */
function analyzeCode(code) {
  const requires = [...code.matchAll(/require\(\s*['"`]([^'"`]+)['"`]\s*\)/g)].map((m) => m[1]);
  const imports = [...code.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  const pkgs = [...new Set([...requires, ...imports].filter((r) => !r.startsWith('.') && !r.startsWith('/') && !r.startsWith('node:')))]
    .map((r) => (r.startsWith('@') ? r.split('/').slice(0, 2).join('/') : r.split('/')[0]));
  const packages = [...new Set(pkgs)];
  const flags = [];
  const add = (level, code_, msg) => flags.push({ level, code: code_, msg });
  const usesSendResponse = /\bsendResponse\b/.test(code) || /exports\.main\s*=\s*(async\s*)?(function\s*\w*)?\s*\(\s*[^,)]+,\s*\w+/.test(code);
  if (!/exports\.main\b|module\.exports\s*=/.test(code)) add('blocker', 'no-main', 'No `exports.main` found: check how this file exports its handler (bundled/webpack output?).');
  if (/\bhapikey\b|apiKey\s*:/.test(code)) add('blocker', 'hapikey', 'Uses a HubSpot API key (`hapikey`/`apiKey`). HubSpot API keys were sunset on 30 Nov 2022: this call already fails. Switch to `process.env.PRIVATE_APP_ACCESS_TOKEN` (Bearer) and add the scopes to app-hsmeta.json.');
  if (/context\.secrets|\bsecrets\s*\.\s*[A-Z_]|\{\s*[^}]*\bsecrets\b[^}]*\}\s*[,)=]/.test(code)) add('shimmed', 'context-secrets', '`context.secrets` does not exist on the new platform; the adapter maps it to `process.env`. Long term: read `process.env.NAME`.');
  if (/\b(context|ctx|c|functionContext|event)\.query\b|\(\s*\{[^}]*\bquery\b[^}]*\}\s*[,)]/.test(code)) add('warn', 'context-query', '`context.query` is undefined in public functions: use `context.params.name[0]`.');
  if (/\blimits\b/.test(code)) add('shimmed', 'context-limits', '`context.limits` is gone (rate-limited calls now get a 429); the adapter returns nulls.');
  if (/context\.endpoint|\bendpoint\b\s*[,}]/.test(code)) add('shimmed', 'context-endpoint', '`context.endpoint` is gone; the adapter fills `{ path, method }`.');
  if (/x-client-ip/i.test(code)) add('shimmed', 'x-client-ip', '`x-client-ip` header is gone; the adapter copies `true-client-ip` into it.');
  if (/if\s*\(\s*!?\s*(context\.)?body\s*\)|body\s*===?\s*undefined|typeof\s+(context\.)?body/.test(code)) add('shimmed', 'empty-body', '`context.body` is now `{}` on bodiless requests; the adapter restores `undefined` for GET/DELETE.');
  if (/require\(\s*['"]request['"]\s*\)/.test(code)) add('warn', 'request-lib', '`request` is deprecated (and was preloaded); it is added to package.json so the code runs, but plan a move to axios/fetch.');
  if (/\bsetTimeout\b|\bwhile\s*\(/.test(code)) add('warn', 'long-running', 'Polling or delays: the new timeout is 15 s per call and work still running after the response may be cut. Test with real data.');
  if (/multiValueHeaders|Set-Cookie/i.test(code)) add('info', 'cookies', 'Sets cookies: documented to work the same; test it.');
  if (/['"]X-[A-Za-z-]+['"]\s*:/.test(code)) add('info', 'x-headers', 'Custom X- headers were dropped before and are passed through now: callers may see new headers.');
  if (/\b(pat-[a-z0-9]{2,4}-[0-9a-f-]{20,}|sk_live_[0-9A-Za-z]{10,}|AKIA[0-9A-Z]{16})/.test(code)) add('blocker', 'hardcoded-secret', 'Looks like a hard-coded token/key: move it to a secret (`hs secret add`) and rotate it.');
  const axiosGlobal = /\baxios\s*[.(]|typeof\s+axios\b/.test(code) && !/require\(\s*['"]axios['"]\s*\)|import\s+axios/.test(code);
  if (axiosGlobal) add('shimmed', 'axios-global', 'Uses `axios` without requiring it (it was preloaded); the wrapper provides it and package.json declares it.');
  return { packages, usesSendResponse, axiosGlobal, flags };
}

/** Parse one .functions folder into endpoint records. */
function readFunctionFolder(dir, root) {
  const cfgPath = path.join(dir, 'serverless.json');
  let cfg;
  const problems = [];
  try { cfg = parseLooseJson(fs.readFileSync(cfgPath, 'utf8')); } catch (e) {
    return { dir, rel: path.relative(root, dir), error: `serverless.json does not parse: ${e.message}`, endpoints: [] };
  }
  let ownPkg = null;
  const pkgPath = path.join(dir, 'package.json');
  if (fs.existsSync(pkgPath)) { try { ownPkg = parseLooseJson(fs.readFileSync(pkgPath, 'utf8')); } catch { problems.push('package.json does not parse'); } }
  const folderSecrets = Array.isArray(cfg.secrets) ? cfg.secrets : [];
  const folderEnv = cfg.environment && typeof cfg.environment === 'object' ? cfg.environment : {};
  const endpoints = [];
  for (const [epPath, ep] of Object.entries(cfg.endpoints || {})) {
    const file = ep && ep.file ? ep.file : null;
    const filePath = file ? path.join(dir, file) : null;
    const code = filePath && fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
    const methods = normMethods(ep && ep.method);
    const env = { ...folderEnv, ...((ep && ep.environment) || {}) };
    const secrets = [...new Set([...folderSecrets, ...((ep && Array.isArray(ep.secrets)) ? ep.secrets : [])])];
    const analysis = code ? analyzeCode(code) : { packages: [], usesSendResponse: false, axiosGlobal: false, flags: [{ level: 'blocker', code: 'missing-file', msg: `File \`${file}\` not found in the backup: fetch it again (\`hs cms fetch\`).` }] };
    const bad = methods.filter((m) => !ALLOWED_METHODS.includes(m));
    if (bad.length) analysis.flags.push({ level: 'blocker', code: 'method', msg: `Method(s) ${bad.join(', ')} not accepted by developer projects (GET, POST, PUT, PATCH, DELETE).` });
    if (methods.includes('PATCH')) analysis.flags.push({ level: 'warn', code: 'patch-403', msg: 'PATCH: a developer reported (HubSpot community, 6 Nov 2026, https://community.hubspot.com/t/164154) that PATCH to a project endpoint gets a plain-text 403 from HubSpot\'s edge while GET/POST work; no fix yet. Test PATCH first after upload; fallback: accept POST and pass the operation in the body or an X-HTTP-Method-Override header.' });
    if (Object.keys(env).length) analysis.flags.push({ level: 'shimmed', code: 'environment', msg: `Environment values (${Object.keys(env).join(', ')}) have no place in the new config; the wrapper sets them in process.env before your code runs (same values as before). Move them to secrets if they are sensitive.` });
    if (ownPkg && ownPkg.scripts && Object.keys(ownPkg.scripts).some((s) => /build|webpack/.test(s + ownPkg.scripts[s]))) analysis.flags.push({ level: 'warn', code: 'build-step', msg: 'The folder has a build step (webpack?): the converted project ships the source; build it or keep only the bundle.' });
    endpoints.push({
      path: epPath.replace(/^\/+|\/+$/g, ''),
      methods, methodDeclared: !!(ep && ep.method !== undefined && ep.method !== null && String(ep.method).trim() !== ''),
      file, filePath, env, secrets, runtime: cfg.runtime || null,
      oldUrl: `/_hcms/api/${epPath.replace(/^\/+/, '')}`,
      newUrl: `/hs/serverless/${epPath.replace(/^\/+/, '')}`,
      ...analysis,
    });
  }
  return { dir, rel: path.relative(root, dir), runtime: cfg.runtime || null, ownPkg, problems, endpoints };
}

function inventory(root) {
  const folders = findFunctionFolders(root).map((d) => readFunctionFolder(d, root));
  const seen = new Map();
  for (const f of folders) for (const ep of f.endpoints) {
    if (seen.has(ep.path)) ep.flags.push({ level: 'blocker', code: 'duplicate-path', msg: `Path \`${ep.path}\` is also defined in ${seen.get(ep.path)}: endpoint paths are global in the account, the last deployed wins. Keep one.` });
    else seen.set(ep.path, f.rel);
  }
  return { root, folders };
}

module.exports = { inventory, analyzeCode, findFunctionFolders, readFunctionFolder, normMethods, PRELOADED, ALLOWED_METHODS };
