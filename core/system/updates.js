'use strict';
// Downloading the mods' own files from its repository.
//
// A release is the repository's branch as it is now: GitHub's API gives the branch's commit and
// its file list (path, size, git's SHA-1 of the bytes). Files are downloaded from that exact
// commit and only written once their git hash matches the list, so a corrupted or half-served
// download is never used. Nothing is signed: what reaches the branch is controlled on GitHub
// (branch protection; .github/CODEOWNERS: code needs the publisher's review, translations do not).
// `source` is either a URL (https://raw.githubusercontent.com/<user>/<repo>/<branch>) or, for
// development, a local folder holding a checkout of the repository.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const USER_AGENT = 'luk-mods';

/**
 * A message when the release is older than the installed core (its version x.y.z in
 * core\config.json), so an update never downgrades the code; null otherwise, and also when either
 * version cannot be read (then updates work as before).
 */
function olderReleaseMessage(installed, offered) {
  const parse = (v) => (/^(\d+)\.(\d+)\.(\d+)/.exec(String(v || '')) || []).slice(1).map(Number);
  const a = parse(installed);
  const b = parse(offered);
  if (a.length !== 3 || b.length !== 3) return null;
  for (let i = 0; i < 3; i++) {
    if (b[i] !== a[i]) return b[i] < a[i] ? `Keeping installed v${installed}; the release v${offered} is older.` : null;
  }
  return null;
}

function isUrl(source) {
  return /^https?:\/\//i.test(source);
}

function sourceOf(config, settings = {}) {
  if (settings.source) return settings.source;
  if (process.env.LUKMODS_SOURCE) return process.env.LUKMODS_SOURCE;
  return `https://raw.githubusercontent.com/${config.repo}/${config.branch || 'main'}`;
}

function get(url, onProgress, redirects = 5) {
  const lib = url.startsWith('https:') ? require('https') : require('http');
  return new Promise((resolve, reject) => {
    const req = lib.get(url, { headers: { 'User-Agent': USER_AGENT, 'Cache-Control': 'no-cache' }, timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolve(get(new URL(res.headers.location, url).toString(), onProgress, redirects - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Download failed (HTTP ${res.statusCode}): ${url}`));
        return;
      }
      const total = Number(res.headers['content-length']) || 0;
      const chunks = [];
      let got = 0;
      res.on('data', (c) => {
        chunks.push(c);
        got += c.length;
        if (onProgress) onProgress(got, total);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`Download timed out: ${url}`)));
    req.on('error', reject);
  });
}

/** Bytes of a repository file. `bust` is added to the URL so a CDN never serves a stale copy. */
async function fetchFile(source, rel, { bust, onProgress } = {}) {
  if (!isUrl(source)) return fs.readFileSync(path.join(source, ...rel.split('/')));
  const url = `${source.replace(/\/+$/, '')}/${rel.split('/').map(encodeURIComponent).join('/')}${bust ? `?v=${bust}` : ''}`;
  return get(url, onProgress);
}

/** Translation files (kept for callers; any collaborator may change them on GitHub). */
const TRANSLATIONS = 'mods/localization/translations/';
const isTranslation = (rel) => rel.startsWith(TRANSLATIONS);

/** Files players get: core/**, dll/**, mods/** (not master.csv, todo/ or *.tmp), the top-level .bat/.sh scripts. */
function isPublished(rel) {
  if (/^[^/]+\.(bat|sh)$/i.test(rel)) return true;
  if (!/^(core|dll|mods)\//.test(rel)) return false;
  const parts = rel.split('/');
  const name = parts[parts.length - 1];
  return !parts.includes('todo') && name !== 'master.csv' && !name.endsWith('.tmp');
}

/** Git's own hash of a file's bytes (the "blob" id the repository lists for it). */
const gitSha = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** { owner, repo, branch } of a https://raw.githubusercontent.com/<owner>/<repo>/<branch> source. */
function githubOf(source) {
  const m = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^?#]+?)\/*$/.exec(source);
  if (!m) throw new Error(`Updates can only come from a GitHub repository (or a local folder), not ${source}.`);
  return { owner: m[1], repo: m[2], branch: m[3] };
}

/** One GitHub API request (JSON). With `etag`, an unchanged answer is 304 and costs no rate limit. */
function api(url, etag) {
  return new Promise((resolve, reject) => {
    const headers = { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' };
    if (etag) headers['If-None-Match'] = etag;
    const req = require('https').get(url, { headers, timeout: 30000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode === 304) return resolve({ notModified: true });
        if (res.statusCode !== 200) {
          const limited = res.statusCode === 403 && res.headers['x-ratelimit-remaining'] === '0';
          return reject(new Error(limited ? 'GitHub is limiting update checks from this network right now; try again in an hour.' : `Update check failed (HTTP ${res.statusCode}): ${url}`));
        }
        try {
          resolve({ json: JSON.parse(Buffer.concat(chunks).toString('utf8')), etag: res.headers.etag });
        } catch (e) {
          reject(e);
        }
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`Update check timed out: ${url}`)));
    req.on('error', reject);
  });
}

/** Every published file of a local checkout: { rel: { sha, size } }. */
function localFiles(dir) {
  const out = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, ...rel.split('/')), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!rel && r !== 'core' && r !== 'dll' && r !== 'mods') continue;
        walk(r);
      } else if (isPublished(r)) {
        const data = fs.readFileSync(path.join(dir, ...r.split('/')));
        out[r] = { sha: gitSha(data), size: data.length };
      }
    }
  };
  walk('');
  return out;
}

let cached = null; // { source, etag, release }: the last answer, reused while the branch has not moved

/**
 * The newest release: { format: 3, name, version, created, commit, base, files: { rel: { sha, size } } }.
 * From GitHub: the branch's current commit and its file list (git's hashes and sizes); files are
 * then downloaded from that exact commit (`base`), so every file belongs to one release. From a
 * local folder (development): its files as they are. There are no signatures: what reaches the
 * branch is decided by GitHub's branch protection and code owners.
 */
async function fetchManifest(source) {
  if (!isUrl(source)) {
    const files = localFiles(source);
    const cfg = JSON.parse(fs.readFileSync(path.join(source, 'core', 'config.json'), 'utf8'));
    return { format: 3, name: cfg.name, version: cfg.version, created: new Date().toISOString(), commit: null, base: source, files };
  }
  const gh = githubOf(source);
  const repoApi = `https://api.github.com/repos/${gh.owner}/${gh.repo}`;
  const branch = await api(`${repoApi}/branches/${encodeURIComponent(gh.branch)}`, cached && cached.source === source ? cached.etag : null);
  if (branch.notModified) return cached.release;
  const commit = branch.json.commit;
  const tree = await api(`${repoApi}/git/trees/${commit.commit.tree.sha}?recursive=1`);
  if (tree.json.truncated) throw new Error('The repository file list is too long for one request.');
  const files = {};
  for (const e of tree.json.tree) if (e.type === 'blob' && isPublished(e.path)) files[e.path] = { sha: e.sha, size: e.size };
  const base = `https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/${commit.sha}`;
  if (!files['core/config.json']) throw new Error('The repository has no core/config.json.');
  const cfgBody = await fetchFile(base, 'core/config.json');
  if (gitSha(cfgBody) !== files['core/config.json'].sha) throw new Error('core/config.json did not download intact. Nothing was changed.');
  const cfg = JSON.parse(cfgBody.toString('utf8'));
  const release = { format: 3, name: cfg.name, version: cfg.version, created: commit.commit.committer.date, commit: commit.sha, base, files };
  cached = { source, etag: branch.etag, release };
  return release;
}

/** Whether `file` already is the release's version of it. */
function fileMatches(file, entry) {
  try {
    const st = fs.statSync(file);
    return st.size === entry.size && gitSha(fs.readFileSync(file)) === entry.sha;
  } catch {
    return false;
  }
}

/** Download `rel` to `dest` unless it already matches; returns true when it was downloaded. */
async function sync(source, manifest, rel, dest, onProgress) {
  const entry = manifest.files[rel];
  if (!entry) throw new Error(`${rel} is not part of this release.`);
  if (fileMatches(dest, entry)) return false;
  const from = manifest.base || source;
  let data = await fetchFile(from, rel, { onProgress });
  if (gitSha(data) !== entry.sha) {
    // a CDN may still be serving the previous copy; try once more without the cache
    data = await fetchFile(from, rel, { bust: Date.now().toString(36), onProgress });
    if (gitSha(data) !== entry.sha) throw new Error(`${rel} did not download intact. Nothing was changed.`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, dest);
  return true;
}

module.exports = { USER_AGENT, TRANSLATIONS, isTranslation, isPublished, gitSha, olderReleaseMessage, isUrl, sourceOf, fetchFile, fetchManifest, sync, sha256, fileMatches };
