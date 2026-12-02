#!/usr/bin/env node
'use strict';
// Point the starter scripts and the core at your GitHub repository (once, before the first release).
//   node maintainer-tools/set-repository.js <github-user>/<repo> [branch]
const fs = require('fs');
const path = require('path');

const [repo, branch = 'main'] = process.argv.slice(2);
if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) {
  console.error('usage: node maintainer-tools/set-repository.js <github-user>/<repo> [branch]');
  process.exit(1);
}
const ROOT = path.join(__dirname, '..');
const edit = (rel, fn) => {
  const f = path.join(ROOT, rel);
  const before = fs.readFileSync(f, 'utf8');
  const after = fn(before);
  fs.writeFileSync(f, after);
  console.log(`${rel}: ${before === after ? 'unchanged' : 'updated'}`);
};
edit('windows-install-azuprojp-mods.bat', (t) => t.replace(/^set "REPO=.*"\r$/m, `set "REPO=${repo}"\r`).replace(/^set "BRANCH=.*"\r$/m, `set "BRANCH=${branch}"\r`));
edit('linux-install-azuprojp-mods.sh', (t) => t.replace(/^REPO=".*"$/m, `REPO="${repo}"`).replace(/^BRANCH=".*"$/m, `BRANCH="${branch}"`));
edit('core/config.json', (t) => {
  const cfg = JSON.parse(t);
  cfg.repo = repo;
  cfg.branch = branch;
  return JSON.stringify(cfg, null, 1) + '\n';
});
console.log('Commit these files; installs update from the repository and branch set here.');
