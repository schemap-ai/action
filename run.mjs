// schemap pull request action. `prepare`: find the maps the PR changes, diff each against the base, validate and
// deliver it. `comment`: post or update one PR comment with the results. Uses the bundled CLI, so it
// needs nothing but Node 22.
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// bin/ in schemap-ai/action, where a release puts the bundle; skill/bin/ beside action/ in this repository
const CLI = [resolve(here, 'bin/schemap.mjs'), resolve(here, '../skill/bin/schemap.mjs')].find((p) => existsSync(p));
const MARKER = '<!-- schemap:pr -->';
const temp = process.env.RUNNER_TEMP ?? '/tmp';
const OUT = join(temp, 'schemap-maps');
const STATE = join(temp, 'schemap-state.json');

const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const pr = event.pull_request;
const repo = process.env.GITHUB_REPOSITORY;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const cli = (...args) => {
  try {
    return {
      code: 0,
      out: execFileSync('node', [CLI, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    };
  } catch (e) {
    return { code: e.status ?? 2, out: String(e.stdout ?? ''), err: String(e.stderr ?? '') };
  }
};
const output = (k, v) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);

function prepare() {
  if (!pr) {
    console.log('not a pull request event: nothing to do');
    return finish([]);
  }
  const base = pr.base.sha;
  try {
    git('cat-file', '-e', `${base}^{commit}`);
  } catch {
    git('fetch', '--no-tags', '--depth=1', 'origin', base);
  }
  const files = git('diff', '--name-only', '--no-renames', base, 'HEAD', '--', `:(glob)${process.env.INPUT_PATHS}`)
    .split('\n')
    .filter(Boolean);
  console.log(`changed maps: ${files.length ? files.join(', ') : 'none'}`);
  mkdirSync(OUT, { recursive: true });

  const maps = files.map((file, i) => {
    const dir = dirname(file);
    const slug = dir.replace(/^\.schemap\//, '').replace(/[^A-Za-z0-9._-]+/g, '_');
    let baseFile = '-';
    try {
      const text = git('show', `${base}:${file}`);
      baseFile = join(temp, `schemap-base-${i}.json`);
      writeFileSync(baseFile, text);
    } catch {}
    const headFile = existsSync(file) ? file : '-';
    const diff = JSON.parse(cli('diff', baseFile, headFile, '--json').out);
    const diffMd = cli('diff', baseFile, headFile, '--md').out.trim();
    const m = { file, dir, slug, status: diff.status, title: diff.title, diffMd, diagnostics: [], delivered: false };
    if (headFile === '-') return m;

    const v = cli('validate', file, '--json');
    m.diagnostics = JSON.parse(v.out || '{"diagnostics":[]}').diagnostics;
    m.valid = v.code === 0;
    if (!m.valid) return m;

    const html = join(OUT, slug, 'map.html');
    mkdirSync(dirname(html), { recursive: true });
    const d = cli('deliver', file, '-o', html, '--embed', 'none');
    m.delivered = d.code === 0;
    // deliver is deterministic: a committed map.svg that differs from a fresh render is out of date
    const committed = join(dir, 'map.svg');
    m.svg = !existsSync(committed)
      ? 'missing'
      : readFileSync(committed, 'utf8') === readFileSync(join(OUT, slug, 'map.svg'), 'utf8')
        ? 'fresh'
        : 'stale';
    return m;
  });
  finish(maps);
}

function finish(maps) {
  writeFileSync(STATE, JSON.stringify({ maps }));
  output('maps', maps.length);
  output('errors', maps.filter((m) => m.valid === false).length);
  output('delivered', maps.filter((m) => m.delivered).length);
  output('out-dir', OUT);
}

const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);

function body(maps) {
  const sha = pr.head.sha;
  const blob = (path) => `https://github.com/${repo}/blob/${sha}/${path}`;
  const parts = [MARKER, '### schemap', ''];
  parts.push(
    maps.length === 1 ? 'This pull request changes **1 map**.' : `This pull request changes **${maps.length} maps**.`,
  );
  for (const m of maps) {
    parts.push('', `#### ${esc(m.title)} · \`${m.file}\` · ${m.status}`, '');
    if (m.status === 'removed') {
      parts.push(m.diffMd);
      continue;
    }
    if (m.valid === false) {
      const errs = m.diagnostics.filter((d) => d.severity === 'error');
      parts.push(`**${errs.length} error${errs.length === 1 ? '' : 's'}**, so the map was not rendered:`, '');
      for (const d of m.diagnostics.slice(0, 20))
        parts.push(`- \`${d.code}\` ${d.subject ? `at \`${d.subject}\`` : ''}: ${esc(d.message)}`);
      parts.push('', `Run \`schemap validate ${m.file}\` for the fixes.`);
      // what changed still helps when the map is broken
      parts.push('', m.diffMd);
    } else {
      // short facts first (what changed, links, problems), the tall preview last and foldable
      parts.push(m.diffMd, '');
      const links = [];
      if (process.env.PREVIEW_URL)
        links.push(`[Open the interactive map](${process.env.PREVIEW_URL}${m.slug}/map.html)`);
      else if (process.env.ARTIFACT_URL)
        links.push(`[Interactive map](${process.env.ARTIFACT_URL}) (download, then open \`${m.slug}/map.html\`)`);
      links.push(`[map.json](${blob(m.file)})`);
      parts.push(links.join(' · '), '');
      if (m.svg === 'stale')
        parts.push(
          `> [!WARNING]\n> \`${m.dir}/map.svg\` is out of date with \`map.json\`. Run \`schemap deliver ${m.file}\` and commit the result.`,
          '',
        );
      if (m.svg === 'missing')
        parts.push(
          `> [!NOTE]\n> No \`map.svg\` is committed next to the map, so there is no preview. Run \`schemap deliver ${m.file}\` and commit it.`,
          '',
        );
      const warns = m.diagnostics.filter((d) => d.severity === 'warning');
      if (warns.length)
        parts.push(
          `${warns.length} warning${warns.length === 1 ? '' : 's'}: ${warns.map((d) => `\`${d.code}\``).join(', ')}`,
          '',
        );
      if (m.svg !== 'missing')
        parts.push(
          `<details open><summary>Preview</summary>\n\n<a href="${blob(`${m.dir}/map.svg`)}"><img src="${blob(`${m.dir}/map.svg`)}?raw=true" alt="${esc(m.title)}" width="760"></a>\n\n</details>`,
        );
    }
    parts.push('', '---');
  }
  return parts.join('\n');
}

async function api(path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function comment() {
  if (!pr) return;
  const { maps } = JSON.parse(readFileSync(STATE, 'utf8'));
  const issue = `/repos/${repo}/issues/${pr.number}/comments`;
  let existing;
  for (let page = 1; !existing; page++) {
    const list = await api(`${issue}?per_page=100&page=${page}`);
    existing = list.find((c) => c.body?.includes(MARKER));
    if (list.length < 100) break;
  }
  if (!maps.length) {
    if (existing)
      await api(`/repos/${repo}/issues/comments/${existing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ body: `${MARKER}\n### schemap\n\nThis pull request no longer changes any maps.` }),
      });
    return;
  }
  const text = body(maps);
  if (existing)
    await api(`/repos/${repo}/issues/comments/${existing.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ body: text }),
    });
  else await api(issue, { method: 'POST', body: JSON.stringify({ body: text }) });
  console.log(existing ? `updated comment ${existing.id}` : 'posted comment');
}

// ── GitHub Pages previews: pr-<number>/<slug>/map.html on the gh-pages branch

function pagesGit(fn) {
  const dir = join(temp, 'schemap-pages');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const token = process.env.GITHUB_TOKEN;
  console.log(`::add-mask::${token}`);
  const auth = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
  const g = (...args) =>
    execFileSync('git', ['-C', dir, '-c', `http.extraheader=${auth}`, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  g('init', '-q');
  g('remote', 'add', 'origin', `https://github.com/${repo}.git`);
  g('config', 'user.name', 'github-actions[bot]');
  g('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
  const sync = () => {
    try {
      g('fetch', '-q', '--depth=1', 'origin', 'gh-pages');
      g('checkout', '-q', '-B', 'gh-pages', 'FETCH_HEAD');
    } catch {
      g('checkout', '-q', '--orphan', 'gh-pages');
    }
  };
  // other pull requests publish too: retry on a rejected push with a fresh copy
  for (let attempt = 1; ; attempt++) {
    sync();
    const changed = fn(dir);
    writeFileSync(join(dir, '.nojekyll'), '');
    g('add', '-A');
    if (!changed || !g('status', '--porcelain').trim()) return;
    g('commit', '-q', '-m', `schemap: ${changed}`);
    try {
      g('push', '-q', 'origin', 'gh-pages');
      return;
    } catch (e) {
      if (attempt >= 4) throw e;
      console.log(`push rejected, retrying (${attempt})`);
    }
  }
}

function pagesBase() {
  if (process.env.PAGES_URL) return process.env.PAGES_URL.replace(/\/?$/, '/');
  const [owner, name] = repo.split('/');
  return name.toLowerCase() === `${owner.toLowerCase()}.github.io`
    ? `https://${name}/`
    : `https://${owner}.github.io/${name}/`;
}

function publish() {
  const { maps } = JSON.parse(readFileSync(STATE, 'utf8'));
  const folder = `pr-${pr.number}`;
  pagesGit((dir) => {
    rmSync(join(dir, folder), { recursive: true, force: true });
    for (const m of maps.filter((x) => x.delivered))
      cpSync(join(OUT, m.slug), join(dir, folder, m.slug), { recursive: true });
    return `preview for #${pr.number} at ${pr.head.sha.slice(0, 7)}`;
  });
  const url = `${pagesBase()}${folder}/`;
  console.log(`published ${url}`);
  output('url', url);
}

function cleanup() {
  const folder = `pr-${pr.number}`;
  pagesGit((dir) => {
    if (!existsSync(join(dir, folder))) return '';
    rmSync(join(dir, folder), { recursive: true, force: true });
    return `remove preview for #${pr.number}`;
  });
  console.log(`removed ${folder}`);
}

const mode = process.argv[2];
if (mode === 'prepare') prepare();
else if (mode === 'publish') publish();
else if (mode === 'cleanup') cleanup();
else if (mode === 'body') console.log(body(JSON.parse(readFileSync(STATE, 'utf8')).maps));
else if (mode === 'comment')
  comment().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
else {
  console.error('usage: run.mjs prepare|publish|comment|cleanup|body');
  process.exitCode = 2;
}
