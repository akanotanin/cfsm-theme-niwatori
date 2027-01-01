<div align="center">
  <img src="preview-cover.png" alt="NIWATORI — CF-Server-Monitor 主题封面" width="920" />
  <h1>NIWATORI</h1>
  <p><strong>CF-Server-Monitor 主题</strong> — 把实时监控数据做成一座可玩的 3D 小鸡农场</p>
  <p><code>纯静态 ES Modules</code> · <code>three.js</code> · <code>WebSocket 实时</code> · <code>MIT</code></p>
</div>

**目录**：[特性](#特性) · [预览](#预览) · [安装](#安装) · [主题设置](#主题设置) · [数据口径与限制](#数据口径与限制) · [本地验收](#本地验收) · [许可](#许可)

## 特性

- **3D 农场**：在线服务器 → 探针鸡（名牌显示 CPU / 内存 / 速率 / 国旗 / 延迟），有数据的探测线路 → 网站鸡；超阈值或网络最差的变暴躁鸡追啄。41 件 GLB、季节 / 圣诞 / 昼夜 / 天气与 WebAudio 音效全随包，无外部 CDN。
- **列表与详情**：`Tab` / 🖥 打开列表；详情含九格信息 + 六张资源图 + 多线路延迟图（1h / 6h / 24h，登录 7d）；网站鸡详情只用 2h 窗口序列。←、浏览器后退、失效深链回落可用。
- **实时 WS**：`batchUpdate` 合并（≤1 次/秒渲染）；详情单台订阅并实时刷新。断线 1s→30s 退避最多 10 次；致命关闭码（1008 / 4401 / 4403 / 4404）停止并提示；页面隐藏断开、回前台补一次当前页 REST 再重连；超出站点 WS 时限询问继续 / 关闭。
- **访问控制与降级**：私有站先登录入口；Turnstile 先验证再进（过期自动重验）；无 WebGL2 降级纯列表（路由 / 设置照常）；390px 触屏可玩。
- **设置与后台**：登录站长见顶栏 ⚙，10 项设置存 `theme_options.niwatori`（合并写回、校验、刷新生效）；左上角 🖥 列表、🛠 管理后台，悬浮层「🛠 后台」同跳 `${apiBase}/admin#/admin`。
- **8 条探测线路**：三网 + BGP + 4 条自定义延迟取 `/api/servers` 的 `ping / loss` 窗口（零额外请求）；关闭三网详情或无窗口时不生成网站鸡并收起顶栏统计。

## 预览

<table>
  <tr><td colspan="2" align="center"><img src="preview.png" alt="NIWATORI 首页（3D 农场）" width="920" /></td></tr>
  <tr><td colspan="2" align="center">首页 · 3D 农场</td></tr>
  <tr><td width="68%" align="center"><img src="preview-detail.png" alt="节点详情" /></td><td width="32%" align="center"><img src="preview-mobile.png" alt="手机视口" /></td></tr>
  <tr><td align="center">节点详情</td><td align="center">手机视口（390px）</td></tr>
</table>

## 安装

产物只有 `dist/`（`index.html` + `assets/`）；`build` 分支另带 `LICENSE` 与 `THIRD-PARTY-NOTICES.md`。

- **主题商店**：后台 → 主题商店 → 找到 **NIWATORI**（id `niwatori`）→ 预览 → 应用（跟随 `build` 分支，按 commit 锁定）。
- **自定义主题 URL**：后台 → 主题商店 → 自定义主题 URL，填 `https://github.com/akanotanin/cfsm-theme-niwatori/tree/build` → 预览 → 应用；可把 `build` 换成具体 commit 固定版本。
- **纯静态托管**：把 `dist/` 放静态空间，`index.html` 加 `<meta name="apiBase" content="https://<Worker 域名>">`，并把静态站 origin 加进 Worker 的 `CORS_ALLOWED_ORIGINS`。`apiBase` 多值只取第一个；跨域不发 Cookie，仅支持公开站只读，设置与私有站需同源（由 Worker 伺服）。

## 主题设置

登录站长可见顶栏 ⚙；存 `theme_options.niwatori`，与已有 `theme_options` 合并写回，整页刷新生效。数字留空 / 越界会拦下提示；也可在后台外观 `theme_options` JSON 手写 `"niwatori": { "geese": 3 }`。

| 分组 | 设置项 | 默认 | 范围 / 选项 | 说明 |
| --- | --- | --- | --- | --- |
| 玩法 | 网站鸡 | 开 | 开 / 关 | 每条探测线路一只；关掉只留探针鸡 |
| | 大白鹅数量 | 2 | 0–8 | 巡场；进领地会啄人 |
| | 看门狗数量 | 1 | 0–3 | 只咬暴躁鸡与大白鹅 |
| | 暴躁鸡 CPU 阈值 | 55 | 1–100 | 超过变暴躁 |
| | 暴躁鸡内存阈值 | 85 | 1–100 | 超过变暴躁 |
| | 最多暴躁鸡 | 0 | 0–64 | 0 = 不限，按压力取前 N |
| 画面与声音 | 季节 | 自动 | 自动（本地月份）/ 春夏秋冬 | 按访客本地月份 |
| | 圣诞装饰 | 自动 | 自动（12/1–1/6）/ 开 / 关 | 冬季窗口开启 |
| | 光照 | 自动 | 自动（北京时间）/ 白天 / 黄昏 | 18:00–06:00 黄昏；`L` 键切 |
| | 音效 | 开 | 开 / 关 | WebAudio；`M` 键静音 |

## 数据口径与限制

- **接口**：只调 `/api/config`、`/api/servers`、`/api/server?id=`、`/api/history/all?id=&hours=`、`/api/ws`、`POST /api/theme_options`（`check.mjs` 强制校验）。
- **请求**：冷加载 config / servers 各一次，首页零其他 REST；详情 `/api/server?id=` 一次（60s 复用、在途共用），切范围仅加一次 `/api/history/all`；深链不拉 `/api/servers`；重连不补 REST，回前台补一次当前页；Turnstile 下 config 最多 2–3 次（过期 403 自动重验，10s 防循环）。
- **显示**：5 分钟内上报为在线；`ping / loss` 窗口 2h / ≤20 点，最新桶 `null` 回退最近有效值；无「今日流量」与备注，展示「本月流量」；丢包 ≠ 断线，延迟 `null` 才断。
- **网站鸡**：最多 8 条有数据线路；详情只用 2h 窗口画最差 8 台，不查 24h / 7d；`show_three_net_details=false` 或无窗口不生成；卡片线路格只显示有新鲜样本的线路。
- **历史 / 限流**：抽稀受 `long_history_points`（默认 120）控制；>24h 需登录；单条 WS 订阅上限 500 台，普通断线最多自动重试 10 次。
- **其他**：国旗走 `/flags/<小写>.svg`（TW→cn），失败退两字母；不实现登录 / 管理页，均跳 `${apiBase}/admin#/admin`，页脚 `Powered by CF-Server-Monitor`；运行时资源全本地（外部仅 Turnstile 脚本与 `apiBase` 国旗）。

## 本地验收

Node 22+，无 npm 依赖。

```bash
npm run check      # 静态自检（结构 / 版本单源 / 语法 / 接口白名单 / 脱敏 / 设置同步）
npm test           # 纯 Node 单测（11 条）
npm run mock       # 本地模拟站 http://127.0.0.1:18099/
npm run verify     # 端到端验收（88 条断言；自带 CFSM 桩 + 无头 Chrome）
```

`verify` 覆盖：请求计数与白名单、WS 订阅 / 合并 / 重连、列表 ↔ 详情 ↔ 返回与 × 回收、Tab 焦点、🛠 后台入口、右下角与悬浮层署名整体链接、加载中隐藏右下角页脚、太阳光晕等软贴图为 DataTexture（防 Safari 彩斑）、右键拖拽异常位移防视角跳、设置弹窗（校验 / 键盘隔离 / 滚轮不缩放相机）、私有站 / Turnstile、回前台恢复、WS 时限弹窗、手机视口、零 `console.error`。可选环境变量 `CFSM_SHOT_DIR`、`CFSM_FLAGS_DIR`、`CFSM_DPR`、`CHROME_PATH`；`check` 词表来自 `.leaklist`（不入库）或 `LEAK_WORDS`。

CI：`main` push / PR 跑 `check` + `test`；`publish-build.yml` 再跑两者后把 `dist/` + `LICENSE` + `THIRD-PARTY-NOTICES.md` 追加提交到 `build`（不 force-push）。

## 许可

[MIT](LICENSE) · 3D 模型 CC BY 4.0（[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)）· three.js MIT。
