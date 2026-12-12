'use strict';
// HTTP methods: what serverless.json declares vs what the callers really send.
// The design manager defaults an endpoint without "method" to GET; developer projects need an explicit
// `methods` array. A wrong list means 405s after the switch, so every endpoint gets a verdict:
//   sure     declared in serverless.json and every caller we could read agrees
//   default  no "method" in serverless.json: GET by default; callers agree or none found
//   unsure   a caller's method could not be read (URL in a variable, wrapper function, ...)
//   mismatch a caller sends a method the endpoint does not declare

const VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const VERB_RE = VERBS.join('|');
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Read the HTTP method of the request built around line `i` (0-based) of `lines`.
 * Looks at the same line first, then a small window after it (fetch options often sit on the next lines).
 * Returns { method, how } or { method: null, how: 'unknown' }.
 */
/**
 * Text of the request call that contains line i: from the nearest `fetch(` / `$.ajax(` / `axios(` at or
 * up to 3 lines before it, to the parenthesis that closes it (at most 15 lines). Falls back to line i
 * alone, so a neighbouring call's options are never read as this one's.
 */
function callWindow(lines, i) {
  const START = /\bfetch\s*\(|\$\.ajax\s*\(|\baxios\s*\(|\baxios\.request\s*\(/g;
  for (let k = i; k >= Math.max(0, i - 3); k--) {
    const hits = [...(lines[k] || '').matchAll(START)];
    if (!hits.length) continue;
    const text = lines.slice(k, k + 15).join('\n');
    const lineStart = lines.slice(k, i).reduce((n, l) => n + l.length + 1, 0);
    const from = hits[hits.length - 1].index;
    let depth = 0, q = null, opened = false;
    for (let p = from; p < text.length; p++) {
      const c = text[p];
      if (q) { if (c === '\\') p++; else if (c === q) q = null; continue; }
      if (c === '"' || c === "'" || c === '`') { q = c; continue; }
      if (c === '(') { depth++; opened = true; } else if (c === ')') { depth--; if (opened && depth === 0) { if (p < lineStart) break; return text.slice(from, p + 1); } }
    }
    if (depth > 0 || !opened) return text.slice(from);
    break; // that call closed before line i: it is not this caller's call
  }
  return lines[i] || '';
}

function detectCallerMethod(lines, i) {
  const line = lines[i] || '';
  const after = callWindow(lines, i);
  const before = lines.slice(Math.max(0, i - 3), i + 1).join('\n');
  let m;
  // Same-line helpers with an explicit verb.
  if ((m = line.match(/\$\.(get|post|getJSON)\s*\(/i))) return { method: m[1].toLowerCase() === 'post' ? 'POST' : 'GET', how: `$.${m[1]}` };
  if ((m = line.match(/\baxios\s*\.\s*(get|post|put|patch|delete)\s*\(/i))) return { method: m[1].toUpperCase(), how: `axios.${m[1]}` };
  if ((m = line.match(/\.open\s*\(\s*['"`](\w+)['"`]/i))) return { method: m[1].toUpperCase(), how: 'XMLHttpRequest.open' };
  if (/\bdata-[\w-]+\s*=\s*["'][^"']*_hcms\/api/i.test(line)) return { method: null, how: 'data attribute read by a script' };
  if (/<form\b[^>]*\baction\s*=\s*["']?[^"'\s>]*_hcms\/api/i.test(line)) {
    if ((m = line.match(/<form\b[^>]*\bmethod\s*=\s*["']?(\w+)/i))) return { method: m[1].toUpperCase(), how: '<form method>' };
    return { method: 'GET', how: '<form> without method' };
  }
  if (/\bhref\s*=\s*["'][^"']*_hcms\/api/i.test(line)) return { method: 'GET', how: 'link (href)' };
  // fetch / $.ajax / axios({...}) with an options object: look for method/type in the window after.
  const callStart = /\bfetch\s*\(|\$\.ajax\s*\(|\baxios\s*\(|\bxhr\b|XMLHttpRequest/.test(before);
  if ((m = after.match(new RegExp(`\\b(method|type)\\s*:\\s*['"\`](${VERB_RE})['"\`]`, 'i')))) return { method: m[2].toUpperCase(), how: `${m[1]}: option` };
  if ((m = after.match(/\.open\s*\(\s*['"`](\w+)['"`]/i))) return { method: m[1].toUpperCase(), how: 'XMLHttpRequest.open' };
  if (/^fetch\s*\(/.test(after) && !/\b(method|type)\s*:/.test(after)) {
    // fetch(url) with no method in sight: GET, unless the options come from a variable.
    const ov = after.match(/fetch\s*\(\s*(?:['"`][^'"`]*['"`]|`[^`]*`|[\w$.]+)\s*,\s*([A-Za-z_$][\w$]*)/);
    if (ov) {
      // fetch(url, opts): read `const opts = { method: ... }` in the same file when it is there.
      const d = lines.findIndex((l) => new RegExp(`\\b(?:const|let|var)\\s+${esc(ov[1])}\\s*=\\s*\\{`).test(l));
      const om = d >= 0 && lines.slice(d, d + 10).join('\n').match(new RegExp(`\\bmethod\\s*:\\s*['"\`](${VERB_RE})['"\`]`, 'i'));
      if (om) return { method: om[1].toUpperCase(), how: `options ${ov[1]} (line ${d + 1})` };
      return { method: null, how: 'fetch options in a variable' };
    }
    return { method: 'GET', how: 'fetch() without method' };
  }
  if (/\$\.ajax\s*\(/.test(before) && !/\b(method|type)\s*:/.test(after)) return { method: 'GET', how: '$.ajax without type' };
  if (callStart) return { method: null, how: 'call options not readable' };
  return { method: null, how: 'URL assigned to a variable or built elsewhere' };
}

/**
 * `var SUBMIT = "/_hcms/api/submit"` or `const base = '/_hcms/api'`: follow the variable through the file.
 * Returns one caller per use, with the endpoint (base + "/segment" when the literal is only a prefix)
 * and the method read at the use site.
 */
function followVariable(lines, i, literalEndpoint) {
  const m = (lines[i] || '').match(/(?:\b(?:const|let|var)\s+|^\s*|[{,]\s*|\bthis\.)([A-Za-z_$][\w$]*)\s*[:=]\s*['"`][^'"`]*_hcms\/api/);
  if (!m) return [];
  const name = m[1];
  const use = new RegExp(`(^|[^\\w$.])${esc(name)}(?![\\w$])`);
  const assign = new RegExp(`\\b${esc(name)}\\s*[:=][^=]`);
  const out = [];
  lines.forEach((l, j) => {
    if (j <= i || !use.test(l) || assign.test(l)) return;
    if (/^\s*(\/\/|\*)|console\.\w+\s*\(|revokeObjectURL/.test(l)) return;
    let endpoint = literalEndpoint;
    const seg = l.match(new RegExp(`\\$\\{\\s*${esc(name)}\\s*\\}\\/?([A-Za-z0-9_\\-./@]+)`)) || l.match(new RegExp(`${esc(name)}\\s*\\+\\s*['"\`]\\/?([A-Za-z0-9_\\-./@]+)`));
    if (seg) endpoint = [literalEndpoint, seg[1]].filter(Boolean).join('/').replace(/[?#].*$/, '').replace(/\/+$/, '');
    if (!endpoint) return;
    let r;
    const verb = l.match(new RegExp(`\\.(get|post|put|patch|delete)\\s*\\(\\s*${esc(name)}\\b`, 'i'));
    if (verb) r = { method: verb[1].toUpperCase(), how: `.${verb[1].toLowerCase()}(${name})` };
    else r = detectCallerMethod(lines, j);
    out.push({ line: j + 1, endpoint, method: r.method, how: `via ${name} (line ${i + 1}): ${r.how}`, text: l.trim().slice(0, 200) });
  });
  return out;
}

/** The endpoint a caller's path belongs to: exact match, else the longest endpoint path it starts with. */
function bestEndpoint(callerPath, paths) {
  if (!callerPath) return null;
  if (paths.includes(callerPath)) return callerPath;
  return paths.filter((p) => callerPath.startsWith(p + '/')).sort((a, b) => b.length - a.length)[0] || null;
}

/**
 * Add a method verdict and flags to every endpoint, from serverless.json and the literal callers.
 * Mutates the endpoints in `inv`; returns a summary per endpoint path.
 */
function crossCheckMethods(inv, callers) {
  const summary = {};
  const all = inv.folders.flatMap((f) => f.endpoints.map((e) => e.path));
  for (const folder of inv.folders) for (const ep of folder.endpoints) {
    const mine = (callers ? callers.literal : []).filter((c) => !c.definition && bestEndpoint(c.endpoint, all) === ep.path);
    const seen = mine.filter((c) => c.method).map((c) => c.method);
    const unknown = mine.filter((c) => !c.method);
    const extra = [...new Set(seen.filter((m) => !ep.methods.includes(m)))];
    let verdict;
    if (extra.length) verdict = 'mismatch';
    else if (unknown.length) verdict = 'unsure';
    else verdict = ep.methodDeclared ? 'sure' : 'default';
    ep.methodVerdict = verdict;
    ep.callerMethods = [...new Set(seen)];
    if (!ep.methodDeclared) {
      ep.flags.push({ level: 'info', code: 'method-default', msg: `No "method" in serverless.json: the design manager used GET, so the new endpoint declares \`["GET"]\`.` });
    }
    if (extra.length) {
      const where = mine.filter((c) => extra.includes(c.method)).map((c) => `\`${c.file}:${c.line}\` (${c.method}, ${c.how})`).join(', ');
      ep.flags.push({ level: 'warn', code: 'method-mismatch', msg: `Callers send ${extra.join(', ')} but the endpoint declares ${ep.methods.join(', ')}: ${where}. Those calls probably fail today already, or the caller is dead code (unverified: check the browser Network tab). The new endpoint keeps the declared methods; add ${extra.join(', ')} to \`methods\` only if those calls must work.` });
    }
    if (unknown.length) {
      ep.flags.push({ level: 'warn', code: 'method-unsure', msg: `Could not read the HTTP method of ${unknown.length} caller(s) (${unknown.slice(0, 3).map((c) => `\`${c.file}:${c.line}\`: ${c.how}`).join('; ')}). Declared: ${ep.methods.join(', ')}. Test the page in a browser (Network tab) after the switch.` });
    }
    summary[ep.path] = { declared: ep.methods, declaredInJson: ep.methodDeclared, callers: ep.callerMethods, unknownCallers: unknown.length, verdict };
  }
  const orphans = (callers ? callers.literal : []).filter((c) => !c.definition && c.endpoint && !bestEndpoint(c.endpoint, all));
  Object.defineProperty(summary, 'orphans', { value: orphans, enumerable: false });
  return summary;
}

module.exports = { detectCallerMethod, followVariable, crossCheckMethods, bestEndpoint, VERBS };
