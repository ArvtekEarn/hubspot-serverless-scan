'use strict';
const fs = require('fs');
const path = require('path');

/** JSON.parse that tolerates // and /* *\/ comments and trailing commas (hand-edited serverless.json files have them). */
function parseLooseJson(text) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += n; i++; } else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; continue; }
    out += c;
  }
  out = out.replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(out);
}

function walk(dir, opts = {}, acc = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (opts.skipDir && opts.skipDir(p, e.name)) continue;
      if (opts.dirs) acc.push(p);
      walk(p, opts, acc);
    } else if (!opts.dirs) acc.push(p);
  }
  return acc;
}

function copyDir(src, dst, filter = () => true) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (!filter(s, e)) continue;
    if (e.isDirectory()) copyDir(s, d, filter);
    else fs.copyFileSync(s, d);
  }
}

function writeFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

/** uid: up to 64 chars of [A-Za-z0-9_.-], unique in the project. */
function makeUid(endpointPath, taken) {
  let base = endpointPath.replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '') || 'fn';
  base = base.slice(0, 60);
  let uid = base;
  let i = 2;
  while (taken.has(uid)) uid = `${base.slice(0, 58)}_${i++}`;
  taken.add(uid);
  return uid;
}

function mdEscape(s) { return String(s).replace(/\|/g, '\\|').replace(/\n/g, ' '); }

module.exports = { parseLooseJson, walk, copyDir, writeFile, makeUid, mdEscape };
