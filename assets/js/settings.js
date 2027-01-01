// 站长设置弹窗（只有登录态可见）：读写 theme_options.niwatori。
//
// CFSM 后台只有一格 theme_options JSON；主题自己提供一页表单，保存走 POST /api/theme_options
// （整对象覆盖，所以保存前先和当前 theme_options 合并，别把内置主题的键冲掉）。
// 访客看不到齿轮；保存后整页刷新，让季节 / 倒计时 / 鹅和狗的数量这类启动期设置一次生效。
import { getConfig, saveThemeOptions } from './cfsm.js?v=1.0.1';

const FIELDS = [
  { group: '玩法' },
  { key: 'showWeb', label: '网站鸡', type: 'bool',
    help: '每条探测线路对应一只网站鸡（显示平均延迟 / 丢包）。关掉之后场上只有探针鸡。' },
  { key: 'geese', label: '大白鹅数量', type: 'number', min: 0, max: 8,
    help: '场上巡场的大白鹅（0–8）：走进领地会被追着啄，跑得快甩得掉。' },
  { key: 'dogs', label: '看门狗数量', type: 'number', min: 0, max: 3,
    help: '鸡舍门口的看门狗（0–3）：只咬暴躁鸡和大白鹅，不咬玩家。' },
  { key: 'hotCpu', label: '暴躁鸡 · CPU 阈值（%）', type: 'number', min: 1, max: 100,
    help: 'CPU 占用超过它的探针鸡会变暴躁，主动追着玩家啄。' },
  { key: 'hotMem', label: '暴躁鸡 · 内存阈值（%）', type: 'number', min: 1, max: 100,
    help: '内存占用超过它的探针鸡也会变暴躁。' },
  { key: 'hotMax', label: '最多暴躁鸡（0 = 不限）', type: 'number', min: 0, max: 64,
    help: '机群很大时限制暴躁鸡数量（按 CPU / 内存压力取前 N 只），0 表示不限。' },
  { group: '画面与声音' },
  { key: 'season', label: '季节', type: 'select',
    options: [['auto', '自动（本地月份）'], ['spring', '春'], ['summer', '夏'], ['autumn', '秋'], ['winter', '冬']],
    help: '决定草色、地面与作物（只影响观感）。「自动」按访客本地月份切换。' },
  { key: 'xmas', label: '圣诞装饰', type: 'select',
    options: [['auto', '自动（12/1–1/6）'], ['on', '开'], ['off', '关']],
    help: '冬季里的圣诞树、彩灯串与礼物盒；只在冬季出现，「自动」按访客本地日期开启。' },
  { key: 'sky', label: '光照', type: 'select',
    options: [['auto', '自动（北京时间）'], ['day', '白天'], ['dusk', '黄昏']],
    help: '「自动」按北京时间 18:00–06:00 切黄昏，其余白天；访客按 L 键可以自己切。' },
  { key: 'sound', label: '音效', type: 'bool',
    help: '啄击 / 扇翅 / 命中都是 WebAudio 现场合成的；访客按 M 可静音。' },
];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

export function initSettings(cfg, _settings, pickSettings) {
  // 只有登录的站长能看到设置入口（访客连齿轮都不渲染）
  if (!cfg || !cfg.authorization) return null;
  const tools = document.getElementById('tools');
  if (!tools || document.getElementById('btn-settings')) return null;

  const btn = document.createElement('button');
  btn.id = 'btn-settings';
  btn.type = 'button';
  btn.title = '主题设置';
  btn.setAttribute('aria-label', '主题设置');
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.setAttribute('aria-expanded', 'false');
  btn.textContent = '⚙';
  tools.appendChild(btn);

  const DEFAULTS = pickSettings(null);
  let overlay = null;

  function close() {
    if (!overlay) return;
    const el = overlay;
    overlay = null;
    el.remove();
    document.documentElement.classList.remove('nw-modal-open');
    btn.setAttribute('aria-expanded', 'false');
    try { btn.focus({ preventScroll: true }); } catch { /* 老浏览器 */ }
    document.removeEventListener('keydown', onKey, true);
  }

  function onKey(e) {
    if (!overlay) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') {
      // 模态框焦点循环：Tab 不出弹窗
      const focusables = [...overlay.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]')]
        .filter((el) => el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !overlay.contains(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (active === last || !overlay.contains(active))) { e.preventDefault(); first.focus(); }
    }
  }

  function fieldHtml(s) {
    if (s.group) return `<h4 class="nw-group">${esc(s.group)}</h4>`;
    const id = `nw-${s.key}`;
    const help = `<i class="nw-help" id="${id}-help">${esc(s.help || '')}</i>`;
    if (s.type === 'bool') {
      return `<label class="nw-row nw-row-check" for="${id}">
        <span class="nw-txt"><b>${esc(s.label)}</b>${help}</span>
        <input type="checkbox" id="${id}" name="${s.key}"></label>`;
    }
    if (s.type === 'number') {
      return `<label class="nw-row" for="${id}">
        <span class="nw-txt"><b>${esc(s.label)}</b>${help}</span>
        <input class="nw-num" type="number" id="${id}" name="${s.key}" min="${s.min}" max="${s.max}" step="1" inputmode="numeric"></label>`;
    }
    const opts = (s.options || []).map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
    return `<label class="nw-row" for="${id}">
      <span class="nw-txt"><b>${esc(s.label)}</b>${help}</span>
      <select class="nw-sel" id="${id}" name="${s.key}">${opts}</select></label>`;
  }

  function fill(form, values) {
    for (const s of FIELDS) {
      if (!s.key) continue;
      const el = form.elements[s.key];
      if (!el) continue;
      el.removeAttribute('aria-invalid');
      if (s.type === 'bool') el.checked = !!values[s.key];
      else el.value = String(values[s.key]);
    }
  }

  /** 读表单并校验：空值/非整数/越界不静默落库，返回 errors 让保存按钮提示并聚焦。 */
  function collect(form) {
    const out = {};
    const errors = [];
    for (const s of FIELDS) {
      if (!s.key) continue;
      const el = form.elements[s.key];
      if (s.type === 'bool') { out[s.key] = !!el.checked; continue; }
      if (s.type === 'number') {
        const raw = String(el.value).trim();
        const n = raw === '' ? NaN : Number(raw);
        if (!Number.isInteger(n) || n < s.min || n > s.max) {
          el.setAttribute('aria-invalid', 'true');
          errors.push({ el, msg: `「${s.label}」需要填 ${s.min}–${s.max} 的整数` });
        } else {
          el.removeAttribute('aria-invalid');
          out[s.key] = n;
        }
        continue;
      }
      out[s.key] = el.value;
    }
    return { out, errors };
  }

  function open() {
    if (overlay) return;
    const cfgNow = getConfig() || cfg;
    const themeOptions = (cfgNow && cfgNow.theme_options && typeof cfgNow.theme_options === 'object')
      ? cfgNow.theme_options : {};
    const current = pickSettings(themeOptions.niwatori);

    overlay = document.createElement('div');
    overlay.className = 'nw-set-overlay';
    overlay.id = 'nw-set';
    overlay.innerHTML = `
      <div class="nw-set" role="dialog" aria-modal="true" aria-labelledby="nw-set-title">
        <header>
          <h3 id="nw-set-title">🐔 Niwatori 主题设置</h3>
          <button type="button" class="nw-x" aria-label="关闭" title="关闭（Esc）">✕</button>
        </header>
        <form class="nw-form" novalidate>${FIELDS.map(fieldHtml).join('')}</form>
        <footer>
          <button type="button" class="nw-reset">恢复默认</button>
          <span class="nw-msg" role="status" aria-live="polite"></span>
          <button type="button" class="nw-cancel">取消</button>
          <button type="button" class="nw-save">保存并刷新</button>
        </footer>
      </div>`;
    document.body.appendChild(overlay);
    document.documentElement.classList.add('nw-modal-open');
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('keydown', onKey, true);

    const form = overlay.querySelector('.nw-form');
    const msg = overlay.querySelector('.nw-msg');
    const saveBtn = overlay.querySelector('.nw-save');
    const cancelBtn = overlay.querySelector('.nw-cancel');
    const resetBtn = overlay.querySelector('.nw-reset');
    fill(form, current);

    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('.nw-x').addEventListener('click', close);
    cancelBtn.addEventListener('click', close);
    resetBtn.addEventListener('click', () => { fill(form, DEFAULTS); msg.textContent = ''; });

    saveBtn.addEventListener('click', async () => {
      const { out: next, errors } = collect(form);
      msg.classList.remove('err');
      if (errors.length) {
        msg.classList.add('err');
        msg.textContent = errors[0].msg;
        try { errors[0].el.focus({ preventScroll: true }); } catch { /* noop */ }
        return;
      }
      const nextOptions = { ...themeOptions, niwatori: next };
      saveBtn.disabled = true; cancelBtn.disabled = true; resetBtn.disabled = true;
      msg.textContent = '正在保存…';
      try {
        await saveThemeOptions(nextOptions);
        msg.textContent = '已保存，正在刷新…';
        setTimeout(() => { location.reload(); }, 350);
      } catch (err) {
        saveBtn.disabled = false; cancelBtn.disabled = false; resetBtn.disabled = false;
        const status = Number(err && err.status) || 0;
        msg.classList.add('err');
        msg.textContent = status === 401
          ? '登录已失效：请重新登录后台后再试。'
          : (status === 403 ? '人机验证已失效：刷新页面后重试。' : `保存失败：${String((err && err.message) || err)}`);
      }
    });

    try { form.elements.showWeb?.focus({ preventScroll: true }); } catch { /* noop */ }
  }

  btn.addEventListener('click', open);
  return { open, close };
}
