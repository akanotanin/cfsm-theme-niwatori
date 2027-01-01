// 纯 Node 单元检查（不需要浏览器）：适配层字段映射 / 合并 / 403 重验 / WS 退避与致命关闭。
// 用法：node scripts/test-cfsm.mjs   （失败退出码 1）
import assert from 'node:assert/strict';

/* ---------- 最小浏览器环境替身 ---------- */
function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _map: m,
  };
}
globalThis.localStorage = memoryStorage();
globalThis.sessionStorage = memoryStorage();
const loaded = [];
globalThis.location = {
  origin: 'http://127.0.0.1:5402',
  protocol: 'http:',
  host: '127.0.0.1:5402',
  pathname: '/',
  search: '',
  hash: '#/',
  reload: () => { loaded.push(Date.now()); },
};
let metaBase = '';
globalThis.document = {
  querySelector: (sel) => (sel === 'meta[name="apiBase"]' ? { content: metaBase } : null),
  hidden: false,
};

class FakeWS {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.listeners = {};
    this.closedByClient = false;
    FakeWS.instances.push(this);
  }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  send(d) { this.sent.push(String(d)); }
  close() { this.closedByClient = true; }
  emit(t, ev = {}) { for (const fn of [...(this.listeners[t] || [])]) fn(ev); }
}
globalThis.WebSocket = FakeWS;

const results = [];
const check = (name, fn) => {
  try { fn(); results.push({ name, ok: true }); console.log(`PASS  ${name}`); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log(`FAIL  ${name} — ${e.message}`); }
};
const checkAsync = async (name, fn) => {
  try { await fn(); results.push({ name, ok: true }); console.log(`PASS  ${name}`); }
  catch (e) { results.push({ name, ok: false, detail: e.message }); console.log(`FAIL  ${name} — ${e.message}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const Cfsm = await import('../dist/assets/js/cfsm.js');

/* ---------- 映射 / 基础工具 ---------- */
check('flagSrc：/flags/<小写>.svg，TW → cn', () => {
  assert.equal(Cfsm.flagSrc('TW'), 'http://127.0.0.1:5402/flags/cn.svg');
  assert.equal(Cfsm.flagSrc('jp'), 'http://127.0.0.1:5402/flags/jp.svg');
  assert.equal(Cfsm.flagSrc(''), '');
  assert.equal(Cfsm.flagSrc('J'), '');
});

check('apiBase：meta 多地址只取第一个，无 meta 落到同源', () => {
  metaBase = 'https://a.example, https://b.example';
  assert.equal(Cfsm.apiBase(), 'https://a.example');
  metaBase = 'https://c.example/';
  assert.equal(Cfsm.apiBase(), 'https://c.example');
  metaBase = '';
  assert.equal(Cfsm.apiBase(), 'http://127.0.0.1:5402');
});

check('hashNodeId：uuid → 稳定数字 id', () => {
  const a = Cfsm.hashNodeId('11111111-1111-4111-8111-111111111111');
  assert.equal(a, Cfsm.hashNodeId('11111111-1111-4111-8111-111111111111'));
  assert.ok(Number.isFinite(a) && a > 0);
  assert.notEqual(a, Cfsm.hashNodeId('22222222-2222-4222-8222-222222222222'));
});

check('mapServer：在线窗口 / 国家码 / 本月流量 / metrics', () => {
  const now = 1_700_000_000_000;
  // CFSM 的 ram/disk/swap 总量以 MB 为单位；ram_used 以 MB 计；net_in/out_speed 为实时速率
  const s = Cfsm.mapServer({
    id: 'u-1', name: '东京一', region: 'jp', last_updated: now - 10000, boot_time: now - 86400000,
    cpu: 23.4, ram_used: 1024, ram_total: 4096, swap_used: 0, swap_total: 1024,
    disk_used: 10240, disk_total: 40960, net_in_speed: 1000, net_out_speed: 2000,
    net_rx: 1000, net_tx: 2000, net_rx_monthly: 1073741824, net_tx_monthly: 1073741824,
    os: 'Debian 12', cpu_info: 'AMD EPYC 7003', cpu_cores: 4, load_avg: '0.5 0.4 0.3',
    tcp_conn: 10, udp_conn: 2, processes: 120, kernel_version: '6.8.0',
  }, 123, now);
  assert.equal(s.uuid, 'u-1');
  assert.equal(s.name, '东京一');
  assert.equal(s.country, 'JP');
  assert.equal(s.online, true);
  assert.equal(s.metrics.cpu, 23.4);
  assert.equal(s.metrics.mem_total, 4294967296);
  assert.equal(s.metrics.mem_used, 1024 * 1024 * 1024);
  assert.equal(s.metrics.tcp, 10);
  assert.equal(s.metrics.procs, 120);
  assert.deepEqual(s.metrics.load, [0.5, 0.4, 0.3]);
  assert.equal(s.month_rx + s.month_tx, 2147483648);
  const old = Cfsm.mapServer({ id: 'u-2', last_updated: now - 10 * 60 * 1000 }, 124, now);
  assert.equal(old.online, false);
});

check('mergeSample：原始字段逐项合并 / 不覆盖站长配置与身份键', () => {
  const srv = { id: 'u-1', name: '东京一', cpu: 10, ram_used: 512, last_updated: 1000 };
  Cfsm.mergeSample(srv, { ts: 2000, data: { cpu: 71.9, net_in_speed: 123 } });
  assert.equal(srv.cpu, 71.9);
  assert.equal(srv.net_in_speed, 123);
  assert.equal(srv.ram_used, 512, '缺字段的旧值应保留');
  assert.equal(srv.last_updated, 2000);
  Cfsm.mergeSample(srv, { ts: 3000, data: { id: 'hack', name: '改名', cpu: 11 } });
  assert.equal(srv.id, 'u-1');
  assert.equal(srv.name, '东京一');
  assert.equal(srv.cpu, 11);
});

check('mapHistory：行 → 时序（时间秒、null 保留、探针分组）', () => {
  const rows = [
    { timestamp: 1000 * 1000, cpu: 10, ram_used: 1024, disk_used: 1024, net_in_speed: 10, net_out_speed: 20, tcp_conn: 3, udp_conn: 4, processes: 5, ping_ct: 33.3, loss_ct: 0 },
    { timestamp: 1060 * 1000, cpu: 20, ram_used: 2048, disk_used: 1024, net_in_speed: 30, net_out_speed: 40, tcp_conn: 6, udp_conn: 7, processes: 8, ping_ct: null, loss_ct: 25 },
  ];
  const d = Cfsm.mapHistory(rows, { ct: '电信', cu: '联通' });
  assert.equal(d.metrics.length, 2);
  assert.equal(d.metrics[0].ts, 1000);
  assert.equal(d.metrics[1].cpu, 20);
  assert.equal(d.metrics[0].mem_used, 1024 * 1024 * 1024);
  assert.equal(d.ping.length, 2);
  assert.equal(d.ping[0].task_id, 1);
  assert.equal(d.probes['1'], '电信');
  assert.deepEqual(d.ping.map((p) => p.latency), [33.3, null]);
  // mapHistory 的丢包平均按有 loss 数字的行计（含延迟为 null 的超时行）→ (0+25)/2
  assert.equal(d.loss['1'], 12.5);
});

/* ---------- loadConfig / 403 重新验证 ---------- */
await checkAsync('loadConfig：拿配置并写 snapshot；verifyTurnstile 写回 verified', async () => {
  const cfg = {
    version: '2.8.8', is_public: true, authorization: false, turnstile_enabled: true,
    turnstile_login_enabled: false, turnstile_site_key: '0xkey', site_title: 'T',
    preferred_theme: 'auto', theme_options: {}, custom_ct_name: '电信', custom_cu_name: '联通',
    custom_cm_name: '移动', custom_bd_name: 'BGP', node_1_name: 'Node 1', node_2_name: 'Node 2',
    node_3_name: 'Node 3', node_4_name: 'Node 4', frontend_ws_timeout_minutes: 3,
    long_history_points: 120,
  };
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), hdrs: init.headers || {} });
    if (String(url).endsWith('/api/config')) {
      const h = init.headers || {};
      const tok = h['X-Turnstile-Token'];
      return new Response(JSON.stringify({ ...cfg, verified: tok === 'good-token', ...(tok === 'good-token' ? { turnstile_verified: 'vt' } : {}) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('{}', { status: 200 });
  };
  const first = await Cfsm.loadConfig(false);
  assert.equal(first.verified, false);
  assert.equal(Cfsm.getConfig().site_title, 'T');
  assert.equal(Cfsm.getConfig().frontend_ws_timeout_minutes, 3);
  const second = await Cfsm.verifyTurnstile('good-token');
  assert.equal(second, true);
  assert.equal(Cfsm.storedTurnstileVerified(), 'vt');
  assert.equal(Cfsm.storedTurnstileToken(), '');
  localStorage.setItem('jwt_token', 'jwt-1');
  const h = Cfsm.authHeaders();
  assert.equal(h.Authorization, 'Bearer jwt-1');
  assert.equal(h['X-Turnstile-Verified'], 'vt');
  localStorage.removeItem('jwt_token');
});

await checkAsync('403（Turnstile 过期）：清凭证并整页重载一次；10 秒内重复 403 不再重载', async () => {
  loaded.length = 0;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Turnstile verification required' }), { status: 403 });
  localStorage.setItem('turnstile_verified', 'vt');
  localStorage.setItem('turnstile_token', 'tk');
  const p = Cfsm.cfsmFetch('/api/servers');
  p.catch(() => {});
  await sleep(30);
  assert.equal(loaded.length, 1, '应触发一次 reload');
  assert.equal(localStorage.getItem('turnstile_verified'), null);
  assert.equal(localStorage.getItem('turnstile_token'), null);
  assert.ok(Cfsm.getConfig() && Cfsm.getConfig().turnstile_site_key === '0xkey', '403 不应丢掉站点配置');
  const p2 = Cfsm.cfsmFetch('/api/servers');
  await assert.rejects(p2, /人机验证已失效/);
  await sleep(30);
  assert.equal(loaded.length, 1, '守卫期内不应再次 reload');
  sessionStorage._map.clear();
});

/* ---------- createLiveSocket ---------- */
await checkAsync('WS：连接地址带 subscribe；open 后发 subscribe 消息', async () => {
  FakeWS.instances.length = 0;
  const live = Cfsm.createLiveSocket({
    scope: 'all', ids: ['u-1', 'u-2'], timeoutMinutes: 0,
    onSample: () => {}, onStatus: () => {}, onTimeout: () => {},
  });
  assert.equal(FakeWS.instances.length, 1);
  const ws = FakeWS.instances[0];
  assert.match(ws.url, /\/api\/ws\?subscribe=all$/);
  ws.emit('open');
  const msg = JSON.parse(ws.sent[0]);
  assert.deepEqual(msg, { type: 'subscribe', scope: 'all', ids: ['u-1', 'u-2'] });
  live.close();
  assert.equal(ws.closedByClient, true);
});

await checkAsync('WS：服务端 1008 关闭 → 不再重连（不进入 1s 死循环）', async () => {
  FakeWS.instances.length = 0;
  let fatal = null;
  Cfsm.createLiveSocket({
    scope: 'all', ids: ['u-1'], timeoutMinutes: 0,
    onSample: () => {}, onStatus: (ok, reason) => { if (!ok) fatal = reason; }, onTimeout: () => {},
  });
  const ws = FakeWS.instances[0];
  ws.emit('open');
  ws.emit('close', { code: 1008, reason: 'invalid subscription' });
  assert.equal(fatal, 'fatal:1008');
  await sleep(1300);
  assert.equal(FakeWS.instances.length, 1, '1008 后不应再建连');
});

await checkAsync('WS：普通断开 → 约 1 秒后自动重连一次', async () => {
  FakeWS.instances.length = 0;
  const live = Cfsm.createLiveSocket({
    scope: 'single', ids: [], timeoutMinutes: 0,
    onSample: () => {}, onStatus: () => {}, onTimeout: () => {},
  });
  const ws = FakeWS.instances[0];
  ws.emit('open');
  ws.emit('close', { code: 1006, reason: '' });
  await sleep(1300);
  assert.equal(FakeWS.instances.length, 2, '应在约 1s 后重连');
  assert.match(FakeWS.instances[1].url, /subscribe=single/);
  live.close();
});

const fail = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - fail} PASS / ${fail} FAIL（共 ${results.length} 条）`);
process.exit(fail ? 1 : 0);
