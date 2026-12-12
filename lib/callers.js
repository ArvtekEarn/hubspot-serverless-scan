'use strict';
const fs = require('fs');
const path = require('path');
const { walk } = require('./util');
const { detectCallerMethod, followVariable } = require('./methods');

const TEXT_EXT = new Set(['.html', '.htm', '.hubl', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.vue', '.json', '.css', '.txt', '.md']);
const LITERAL = /\/?_hcms\/api\/?/g;

/**
 * Find callers in the design manager backup (templates, partials, modules, JS) and, optionally, in exported page HTML.
 * Two kinds: literal `_hcms/api` references (rewritable), and "suspects": the endpoint's last path segment in quotes
 * in a file with no literal reference (paths built at runtime). Function folders themselves are skipped.
 */
function findCallers(root, endpoints) {
  const files = walk(root, { skipDir: (p, n) => n.endsWith('.functions') }).filter((f) => TEXT_EXT.has(path.extname(f).toLowerCase()));
  const literal = [];
  const suspects = [];
  const segs = endpoints.map((e) => ({ path: e.path, seg: e.path.split('/').filter(Boolean).pop() })).filter((s) => s.seg && s.seg.length >= 4);
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    if (text.length > 5e6) continue;
    const lines = text.split(/\r?\n/);
    let hasLiteral = false;
    lines.forEach((line, i) => {
      if (line.includes('_hcms/api')) {
        hasLiteral = true;
        const m = line.match(/_hcms\/api\/([A-Za-z0-9_\-./@]+)/);
        const endpoint = m ? m[1].replace(/['"`?#$].*$/, '').replace(/\/+$/, '') || null : null;
        const isDoc = /\.(md|txt)$/i.test(f);
        const isComment = isDoc || /^\s*(\/\/|\*|\/\*|<!--|\{#)/.test(line);
        const uses = isComment ? [] : followVariable(lines, i, endpoint);
        if (isComment) {
          literal.push({ file: path.relative(root, f), line: i + 1, endpoint, method: null, how: isDoc ? 'documentation' : 'comment', definition: true, text: line.trim().slice(0, 200) });
        } else if (uses.length) {
          // The literal only defines a URL or prefix; each use is a caller with its own method.
          literal.push({ file: path.relative(root, f), line: i + 1, endpoint, method: null, how: `defines ${uses.length} call(s) below`, definition: true, text: line.trim().slice(0, 200) });
          for (const u of uses) literal.push({ file: path.relative(root, f), ...u });
        } else {
          const how = detectCallerMethod(lines, i);
          literal.push({ file: path.relative(root, f), line: i + 1, endpoint, method: how.method, how: how.how, text: line.trim().slice(0, 200) });
        }
      }
    });
    if (!hasLiteral) {
      lines.forEach((line, i) => {
        for (const s of segs) {
          const re = new RegExp(`['"\`/]${s.seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`?/]`);
          if (re.test(line) && /fetch|axios|ajax|XMLHttpRequest|url|endpoint|api|\$\.(get|post)/i.test(line)) {
            suspects.push({ file: path.relative(root, f), line: i + 1, endpoint: s.path, text: line.trim().slice(0, 200) });
          }
        }
      });
    }
  }
  return { literal, suspects, scanned: files.length };
}

module.exports = { findCallers, LITERAL };
