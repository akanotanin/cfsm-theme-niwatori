// 静态自检（CFSM 版主题仓库）：
//   产物结构 / index.html 资源与 importmap / README 图片 / 版本单源 / 模块闭包 /
//   语法（dist JS + vendor addons + scripts + tools）/ 模型清单对账 /
//   接口白名单（只允许 CFSM 的 6 个接口，禁 setInterval 轮询）/ 脱敏扫描 / 设置项同步。
// 用法：node scripts/check.mjs  （失败退出码 1）
// 脱敏词表：本地 `.leaklist`（不入库）或环境变量 `LEAK_WORDS`（换行/逗号分隔；/…/ 或 re: 开头按正则）。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve as resolvePath } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolvePath(fileURLToPath(new URL('..', import.meta.url)));
const DIST = join(ROOT, 'dist');
const ASSETS = join(DIST, 'assets');
const errors = [];
const fail = (msg) => errors.push(msg);
const read = (p) => readFileSync(p, 'utf8');
const relOf = (p) => relative(ROOT, p).replace(/\\/g, '/');

/** 去掉 JS 注释（字符串 / 模板串 / 正则字面量里的 // 不当注释）。 */
function stripComments(src) {
  let out = '';
  let i = 0;
  let quote = '';
  const regexAfter = '([{,;=:!?&|+-*%^~<>';
  let prevSig = '';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 2; continue; }
      if (c === quote) quote = '';
      i++; continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    // 正则字面量（前面是运算符/开括号等表达位置）：原样保留，别让里面的引号搞乱状态
    if (c === '/' && regexAfter.includes(prevSig)) {
      out += c; i++;
      let inClass = false;
      while (i < src.length) {
        const ch = src[i];
        out += ch;
        if (ch === '\\') { out += src[i + 1] ?? ''; i += 2; continue; }
        if (ch === '[') inClass = true;
        else if (ch === ']') inClass = false;
        else if (ch === '/' && !inClass) { i++; break; }
        else if (ch === '\n') { i++; break; }
        i++;
      }
      prevSig = '/';
      continue;
    }
    out += c;
    if (!/\s/.test(c)) prevSig = c;
    i++;
  }
  return out;
}

/** 把字符串 / 模板串 / 正则里的「内容」换成空格（保留引号与长度），用于禁用词扫描，避免文案误报。 */
function blankStrings(src) {
  let out = '';
  let i = 0;
  let quote = '';
  while (i < src.length) {
    const c = src[i];
    if (!quote) {
      if (c === '"' || c === "'" || c === '`') { quote = c; out += c; }
      else out += c;
      i++; continue;
    }
    if (c === '\\') { out += '  '; i += 2; continue; }
    if (c === quote) { quote = ''; out += c; i++; continue; }
    out += c === '\n' ? '\n' : ' ';
    i++;
  }
  return out;
}

const pkg = JSON.parse(read(join(ROOT, 'package.json')));
const VERSION = pkg.version;

/* 1. 产物结构：dist 顶层只有 index.html + assets/，不打包国旗 */
if (!existsSync(join(DIST, 'index.html'))) fail('缺少 dist/index.html');
for (const name of existsSync(DIST) ? readdirSync(DIST) : []) {
  if (name !== 'index.html' && name !== 'assets') fail(`dist 顶层只允许 index.html 与 assets/，发现：${name}`);
}
if (existsSync(join(ASSETS, 'vendor', 'flags'))) fail('不应打包国旗（走 Worker 的 /flags/<code>.svg）');

/* 2. index.html：无 <base>、资源都在 ./assets/、无外链脚本/样式 */
const html = read(join(DIST, 'index.html'));
if (/<base\b/i.test(html)) fail('index.html 不应有 <base>');
const hrefs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1])
  .filter((u) => !/^(https?:|#|mailto:)/.test(u));
for (const ref of hrefs) {
  if (ref === '/admin#/admin') continue;
  if (!ref.startsWith('./assets/')) { fail(`index.html 引用了非 assets/ 路径：${ref}`); continue; }
  if (!existsSync(join(DIST, ref.split('?')[0].replace(/^\.\//, '')))) fail(`index.html 引用的文件不存在：${ref}`);
}
const importmap = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
if (!importmap) fail('index.html 缺少 importmap');
else {
  try {
    const map = JSON.parse(importmap[1]);
    for (const v of Object.values(map.imports || {})) {
      if (!String(v).startsWith('./assets/')) fail(`importmap 地址不在 ./assets/：${v}`);
    }
    const three = map.imports?.three;
    if (three && !existsSync(join(DIST, three.replace(/^\.\//, '')))) fail(`importmap 的 three 文件不存在：${three}`);
  } catch { fail('importmap 不是合法 JSON'); }
}
for (const m of html.matchAll(/<script[^>]+src="([^"]+)"/g)) if (/^https?:/.test(m[1])) fail(`index.html 引用了外链脚本：${m[1]}`);
for (const m of html.matchAll(/<link[^>]+href="([^"]+)"/g)) if (/^https?:/.test(m[1])) fail(`index.html 引用了外链样式：${m[1]}`);
if (!/Powered by CF-Server-Monitor/.test(html)) fail('index.html 缺少 Powered by CF-Server-Monitor');

/* 3. README 引用的本地图片必须存在 */
if (existsSync(join(ROOT, 'README.md'))) {
  const md = read(join(ROOT, 'README.md'));
  const imgs = [...md.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((m) => m[1])
    .concat([...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]));
  for (const src of imgs) {
    if (/^(https?:|data:)/.test(src)) continue;
    if (!existsSync(join(ROOT, src))) fail(`README 引用的图片不存在：${src}`);
  }
}

/* 4. 版本号单源：package.json / index.html ?v= / theme-boot V / 所有相对 import ?v= */
const checkV = (where, v) => { if (v !== VERSION) fail(`版本号不一致：${where} = ${v}，package.json = ${VERSION}`); };
for (const m of html.matchAll(/\?v=([^"'&\s]+)/g)) checkV('index.html', m[1]);
const boot = read(join(ASSETS, 'js', 'theme-boot.js'));
const bootV = boot.match(/const V = '([^']+)'/);
if (!bootV) fail('theme-boot.js 找不到 const V');
else checkV('theme-boot.js', bootV[1]);

/* 5. 模块闭包 + import ?v= + 语法 */
const jsDir = join(ASSETS, 'js');
const jsFiles = readdirSync(jsDir).filter((f) => f.endsWith('.js'));
const importRe = /(?:^|[^\w])import\s+(?:[^'"]*?\s+from\s+)?['"](\.\/[^'"]+)['"]|import\(\s*['"](\.\/[^'"]+)['"]\s*\)/g;
const seen = new Set();
const queue = [];
for (const m of html.matchAll(/src="\.\/assets\/(js\/[^"?]+)/g)) queue.push(m[1]);
if (!queue.length) fail('index.html 没引用 assets/js 入口模块');
while (queue.length) {
  const rel = queue.shift();
  if (seen.has(rel)) continue;
  seen.add(rel);
  const full = join(DIST, 'assets', rel);
  if (!existsSync(full)) { fail(`模块不存在：assets/${rel}`); continue; }
  const src = stripComments(read(full));
  for (const m of src.matchAll(importRe)) {
    const spec = m[1] || m[2];
    const [pathPart, query] = spec.split('?');
    const v = (query || '').match(/(?:^|&)v=([^&]+)/);
    if (!v) fail(`${rel} 的相对 import 缺少 ?v=：${spec}`);
    else checkV(rel, v[1]);
    const targetRel = relative(join(DIST, 'assets'), resolvePath(join(full, '..'), pathPart)).replace(/\\/g, '/');
    if (targetRel.startsWith('..')) fail(`${rel} 解析到 assets 之外：${spec}`);
    else if (!existsSync(join(DIST, 'assets', targetRel))) fail(`${rel} 引用的模块不存在：${spec}`);
    else queue.push(targetRel);
  }
  // theme-boot 通过 loadMod('./main.js') 这类字符串参数动态加载入口（模板串里带 ?v=${V}）
  for (const m of src.matchAll(/loadMod\(\s*['"](\.\/[^'"?]+)/g)) {
    const targetRel = relative(join(DIST, 'assets'), resolvePath(join(full, '..'), m[1])).replace(/\\/g, '/');
    if (existsSync(join(DIST, 'assets', targetRel))) queue.push(targetRel);
    else fail(`${rel} 动态加载的模块不存在：${m[1]}`);
  }
}
const orphans = jsFiles.filter((f) => !seen.has(`js/${f}`));
if (orphans.length) fail(`未被引用的模块（死代码 / 漏挂入口）：${orphans.join(', ')}`);

/* 6. 语法检查：dist JS（含 vendor addons）+ scripts + tools */
const syntaxFiles = [];
for (const f of jsFiles) syntaxFiles.push(join(jsDir, f));
const walkJs = (dir) => {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkJs(full);
    else if (/\.m?js$/.test(name)) syntaxFiles.push(full);
  }
};
walkJs(join(ASSETS, 'vendor', 'addons'));
for (const dir of ['scripts', 'tools']) {
  const d = join(ROOT, dir);
  if (existsSync(d)) for (const name of readdirSync(d)) if (/\.m?js$/.test(name)) syntaxFiles.push(join(d, name));
}
for (const full of syntaxFiles) {
  try {
    execFileSync(process.execPath, ['--input-type=module', '--check'], {
      input: readFileSync(full), stdio: ['pipe', 'ignore', 'pipe'],
    });
  } catch (e) {
    fail(`语法检查失败：${relOf(full)} — ${String(e.stderr || e.message).split('\n')[0]}`);
  }
}

/* 7. 模型清单对账：model-ids.js ↔ vendor/models/*.glb ↔ manifest.json */
{
  const midSrc = stripComments(read(join(jsDir, 'model-ids.js')));
  const ids = [...midSrc.matchAll(/['"]([a-z0-9-]+)['"]/g)].map((m) => m[1]);
  const uniq = new Set(ids);
  if (ids.length !== uniq.size) fail('model-ids.js 有重复模型 id');
  const modelDir = join(ASSETS, 'vendor', 'models');
  for (const id of uniq) if (!existsSync(join(modelDir, `${id}.glb`))) fail(`缺少模型文件：${id}.glb`);
  const manifestPath = join(modelDir, 'manifest.json');
  if (!existsSync(manifestPath)) fail('缺少 vendor/models/manifest.json');
  else {
    try {
      const man = JSON.parse(read(manifestPath));
      if (Number(man.count) !== uniq.size) fail(`manifest.count=${man.count} 与 MODEL_IDS(${uniq.size}) 不一致`);
      const mans = new Set(Array.isArray(man.ids) ? man.ids : []);
      for (const id of uniq) if (!mans.has(id)) fail(`manifest 缺少模型：${id}`);
      for (const id of mans) if (!uniq.has(id)) fail(`MODEL_IDS 缺少模型：${id}`);
    } catch { fail('manifest.json 不是合法 JSON'); }
  }
}

/* 8. 接口白名单 / 禁用轮询（dist JS + index.html 内联脚本；先去注释再分两套视图） */
const ALLOWED_API = new Set([
  '/api/config', '/api/servers', '/api/server', '/api/history/all', '/api/ws', '/api/theme_options',
]);
function scanJsSource(raw, where) {
  const code = stripComments(raw);                 // 留字符串：接口路径都在字符串里
  for (const m of code.matchAll(/(?:['"`}])(\/api(?:\/[A-Za-z0-9_/-]*)?)/g)) {
    const clean = m[1].replace(/\/+$/, '');
    if (!ALLOWED_API.has(clean)) fail(`接口白名单之外：${where} 用了 ${m[1]}`);
  }
  const bare = blankStrings(code);                 // 抹掉字符串内容：禁用词扫描别被文案误报
  if (/\bsetInterval\s*\(/.test(bare)) fail(`禁止 setInterval 轮询：${where}`);
  if (/\/chicken\//.test(bare)) fail(`不应出现 /chicken/ 路径：${where}`);
}
const distJs = [];
const walkDist = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { if (name !== 'vendor') walkDist(full); }
    else if (name.endsWith('.js')) distJs.push(full);
  }
};
walkDist(ASSETS);
for (const full of distJs) scanJsSource(read(full), relOf(full));
for (const m of html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
  if (m[1].trim()) scanJsSource(m[1], 'dist/index.html（内联脚本）');
}

/* 9. 设置项同步：theme-boot 的 DEFAULTS 与 settings.js 的 FIELDS 必须同一组键 */
const keysOf = (block) => [...block.matchAll(/^\s{2,4}(\w+):/gm)].map((m) => m[1]);
const defBlock = boot.match(/export const DEFAULTS = \{([\s\S]*?)\n\};/)?.[1] || '';
const defKeys = keysOf(defBlock);
const settingsSrc = read(join(jsDir, 'settings.js'));
const fieldKeys = [...settingsSrc.matchAll(/\{\s*key:\s*'(\w+)'/g)].map((m) => m[1]);
if (defKeys.length !== 10) fail(`DEFAULTS 应有 10 个键，实际 ${defKeys.length}：${defKeys.join(',')}`);
if (defKeys.slice().sort().join(',') !== fieldKeys.slice().sort().join(',')) {
  fail(`设置项与默认值不同步：DEFAULTS=${defKeys.join(',')} / FIELDS=${fieldKeys.join(',')}`);
}

/* 10. 脱敏扫描：扫全部 tracked 文本文件；词表来自 LEAK_WORDS 环境变量或本地 .leaklist（不入库） */
const TEXT_EXT = /\.(?:js|mjs|css|html|md|json|ya?ml|txt|svg|toml|sh|ps1)$|(?:^|\/)(?:\.gitignore|\.gitattributes|\.leaklist)$/;
function trackedTextFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\0').filter(Boolean).map((f) => join(ROOT, f))
      .filter((f) => TEXT_EXT.test(f.replace(/\\/g, '/')) && existsSync(f) && statSync(f).size < 1024 * 1024);
  } catch {
    // 非 git 目录：退回遍历（排除大目录/二进制）
    const out = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        if (['.git', 'node_modules', 'shots', 'release'].includes(name)) continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (TEXT_EXT.test(full.replace(/\\/g, '/')) && statSync(full).size < 1024 * 1024) out.push(full);
      }
    };
    walk(ROOT);
    return out;
  }
}
const leakWords = [];
const addWords = (raw) => {
  for (const line of String(raw || '').split(/[\r\n,]+/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    leakWords.push(s);
  }
};
if (process.env.LEAK_WORDS) addWords(process.env.LEAK_WORDS);
if (existsSync(join(ROOT, '.leaklist'))) addWords(read(join(ROOT, '.leaklist')));
const wordChecks = leakWords.map((w) => {
  const m = w.match(/^re:(.+)$/) || w.match(/^\/(.+)\/$/);
  const re = m ? new RegExp(m[1], 'gi') : new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  return [re, m ? `词表正则 /${m[1]}/` : `词表命中：${w}`];
});
const genericChecks = [
  [/[A-Za-z]:[\\/]Users[\\/][^\\/\s]+/g, '本机 Windows 用户路径'],
  [/\/Users\/[a-z0-9_-]+\//gi, '本机用户路径'],
  [/(?<![\d.])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?![\d.])/g, '内网 IP'],
];
for (const full of trackedTextFiles()) {
  const src = read(full);
  for (const [re, label] of [...genericChecks, ...wordChecks]) {
    const m = src.match(re);
    if (m) fail(`${label}：${relOf(full)}（${String(m[0]).slice(0, 40)}）`);
  }
}
if (!process.env.LEAK_WORDS && !existsSync(join(ROOT, '.leaklist'))) {
  console.log('  · 没有脱敏词表（LEAK_WORDS / .leaklist）：只跑了通用路径 / 内网 IP 规则');
}

if (errors.length) {
  console.error(`\n✗ 自检失败（${errors.length} 条）：`);
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log(`✓ 自检通过（${jsFiles.length} 个模块 / ${syntaxFiles.length} 个脚本语法，版本 ${VERSION}${orphans.length ? `，孤儿模块 ${orphans.length}` : ''}）`);
