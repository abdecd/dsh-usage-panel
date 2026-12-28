# AGENTS.md — dsh-usage-panel

DeepSeek Harness 的 Token 用量统计插件（设置页「消耗统计」）。Host 半只读重扫会话日志 + RPC，Client 半渲染 KPI / 热力图 / 堆叠柱图 / 环形图。本文档是给 AI 与协作者的项目说明书：开发策略 + 踩坑记录。**新坑踩到后必须即时回填本文档。**

## 1. 仓库与迭代规范

- **main 冻结**：每次发布后 main 即"已打包状态"，禁止直接在 main 上开发。新迭代一律：
  ```sh
  cd dsh-usage-panel
  git worktree add -b vX.Y.0 ../dsh-usage-panel-vX.Y main
  ```
  在 worktree 分支上开发 → 合并回 main → `npm version` → 发布 → 打 tag → `git worktree remove` 清理。
- 发布过的版本由 tag 保留（当前 `v0.1.0`）；紧急热修走 `vX.Y.1` 短分支，同样不碰 main 直接改。

## 2. 常用命令（v0.2.0 TS 化后）

```sh
npm install          # devDeps: typescript / esbuild / @types/react / @deepseek-ai/* (DSH 0.4.0-rc.1, Cordis ~4.3.0, React ^19.3.1；含 storage-domain、renderer、settings 类型)
npm run build        # esbuild: src/host → lib/index.js (ESM) + src/client → ModuleLoader CJS + 声明
npm run typecheck    # tsc --noEmit (strict, noUncheckedIndexedAccess)
npm test             # node --test（tests/ 纯函数单测，fixture 锁口径）
npm run check-pack   # 打包门禁（见 §3）
npm pack --dry-run   # 发布前人工确认清单
```

## 3. npm 打包与发布硬性规则

1. **禁止把 README 的静态资产打进 tarball**（`assets/` 下任何 gif/png 等）。`package.json` 的 `files` 白名单只含 `lib/`、`cordis.patch.yml`、`README.md`、`README.zh-CN.md`。
2. `assets/` 只存 git（GitHub 页面渲染用）；README 内图片一律引用 GitHub raw 绝对 URL（npm 页面不依赖 tarball 资产也能渲染）。
3. `scripts/check-pack.mjs` 门禁挂在 `prepublishOnly` 与 CI publish：解析 `npm pack --dry-run --json`，出现 `assets/` 前缀或图片扩展名即失败。**任何人不得绕过。**
4. 发布顺序：build → typecheck → test → check-pack → `npm publish`（OIDC Trusted Publishing，无 token）→ tag 推送。
5. 历史教训：v0.1.0 tarball 实测含 5 张图约 766KB（demo.gif 578KB），属于打包污染，v0.2.0 起修复。

## 4. 架构与代码规范

- 分层：`src/shared/`（双端纯函数，无 IO）→ `src/host/`（Cordis 插件，node ESM）→ `src/client/`（浏览器，React TSX）。
- **wire 契约单一来源**：host↔client 的载荷/错误码只定义在 `src/shared/contract.ts`，双端 import，禁止两端各自手写形状。
- 组件拆分：单文件 ≤ ~300 行（竞品 token-usage 的 1453 行 god component 是反面教材）。
- host 错误只返回**机器可读错误码**，client 按码查词典渲染——禁止 host 返回中文文案再由 client 正则匹配翻译（dashboard `i18n.tsx:26-45` 的脆做法）。
- 纯函数先行：聚合/单位换算/四分位/导出防护等逻辑必须先抽成纯函数 + 单测，再进 UI。
- 客户端 bundle 形态是硬契约：`window.__ModuleLoader__.load({ id: 'dsh-usage-panel', factory(require) })`，`exports.apply` + `exports.inject`。改这个形状等于破坏宿主加载。构建 = esbuild + `scripts/wrap-client.mjs`（wrapper 里 `var React = require('react')` 供经典 JSX transform 使用）。
- **数据路径二选一（同一 reducer）**：投影模式（`sessionProjections` + `sessionData`，增量落盘）与全量重扫模式（`sessionQuery` 重放）共用 `src/host/projection.ts` 的 `applyEvent`。加记账逻辑只改 reducer + 单测，两路同时生效。模式切换在 `src/host/index.ts` 的 `mode` 判定，fail-soft（注册失败 → scan → none）。两路之上另有 `storageDomain` 的 `usage_stats` 历史账本：以 `SessionPersistence.list()`（旧版 `listSnapshots()`）的 revision 命中每会话结果，原始日志删除后仍从账本聚合。
- 测试：`tests/*.test.ts` 用 esbuild 编译后跑 Node 内置 test runner；fixture 锁口径（UTC 日桶、fork 去重、重试替换、压缩归因）。

## 5. 正确性红线（本项目的壁垒，任何重构不得破坏）

1. **fork 去重**：`header.seedLength` 之后的 `assistant/message` 才计数（竞品 dashboard 无此逻辑会重复计费）。
2. **模型/Provider 归因**：`request/context` 打底，`request/header` 覆盖；旧日志缺少 request 事件时，以 `assistant/message.message.source` 的实际模型路由为准；无法恢复时才保留 `unknown`，禁止冒充其他真实模型。
3. **四桶记账**：input/output/cacheRead/cacheWrite 分开；v0.2.0 起升级为落盘投影后：流式 `assistant/chunk` 的 provisional usage 必须被最终 `assistant/message` 覆盖；`llm/retry` 独立计数；`compaction/summary` 独立归因；reasoning 已含于 output，不重复加。
4. **日期口径 UTC**：dayKey 用 UTC 桶（v0.1.0 用本地时区，跨时区漂移），README 与 UI 必须显式声明口径。
5. **只读承诺**：永不写回原始会话日志；投影 checkpoint 与 `usage_stats` 账本都是独立派生数据，不触碰原始日志。
6. **安全边界**：RPC 经 Connection 注册到需认证的 `webServer` 路由（DSH 0.4 已移除 per-channel `{ authority: 'loopback' }` 参数；Host/Origin 与认证由 Connection/WebServer 统一校验），不开放裸 HTTP 端口。
7. **入口稳定**：`settings.section` id `usage-stats`、order 25、RPC 通道 `/usage-stats`——这些 id 被宿主配置引用，改名即破坏安装。

## 6. 踩坑记录（本项目真实踩过/分析确认的坑）

### 6.1 v0.1.0 数据正确性缺陷（v0.2.0 修复）

| 坑 | 现象 | 修复 |
|---|---|---|
| 静默吞错 | `catch (err) { continue }` 跳过坏会话，汇总永远像完整账单 | 覆盖度诊断：payload.coverage 计数 + 日志披露 + UI 声明"部分数据" |
| 本地时区 dayKey | "今天"边界随设备时区漂移 | UTC 桶 + 单测锁口径 |
| 重试重复累计 | 同一 step 多条 `assistant/message`（重试）被重复计入 | 落盘投影：authoritative 覆盖 + retry 独立 |
| 压缩混入普通用量 | compaction 产生的 token 计入常规输出 | 投影中 compaction 独立归因 |
| 缓存数据白采集 | cacheRead/cacheWrite 已采集但只并进"输入"展示 | 四桶独立露出 + 缓存命中率 KPI |

### 6.2 代码级边界坑（TS 重构时保留原注释，不得删）

- **React hook 顺序不变量**：KPI 的 `useCountUp` 必须在条件渲染分支之前无条件调用，否则 hook 顺序错乱。
- **环形图不能用 `transform` 属性定位段**：`dsw-ust-donut-spin` 关键帧拥有 rotation，CSS transform 会被覆盖；段定位只能靠 `strokeDashoffset`。
- **SVG circle 的 bbox 是整图**：donut tooltip 不能用 rect 锚定（所有段都会钉到同一位置），必须用 `e.clientX/Y` 跟随指针。
- **日期解析**：`new Date('YYYY-MM-DD')` 会按 UTC 解析导致非 UTC 时区日偏移；必须手动 `new Date(y, m-1, d)` 构造本地午夜。
- **SWR 竞态**：inflight 去重 + `disposed` 检查 + `ctx.effect` 清理定时器，三者缺一就会在卸载后回写缓存或泄漏定时器。
- **样式注入生命周期**：`<style data-plugin-css>` 挂 effect 清理；重复加载时先查现有 tag，否则 HMR/双挂载产生重复样式。

### 6.3 竞品红线（明确不吸收，见 iteration-strategy.md §6）

200 会话静默截断（token-stats）；裸 HTTP 无 authority（token-stats）；不看页面可见性的 10s 轮询（token-stats）；无 fork/seed 去重（dashboard）；硬编码虚构价格表（dashboard）；宿主 DOM 探测做悬浮窗（dashboard）；host 文案正则做 i18n（dashboard）；缓存字段白名单人工维护（dashboard）；1453 行 god component（token-usage）；install.js 字符串改用户 patch（token-stats）；tsdown 硬依赖 monorepo checkout（token-usage）。

### 6.4 v0.2.0 开发期踩坑（TS 化 + 投影期间真实踩过）

- **DSH locale ID 是 `'zh'` / `'en'`，不是 `'zh-CN'/'en-US'`**（真实事故：词典注册到错误 ID 下，页面全部显示原始键 `nav.label` 等）。注册用 `locale.register(NS, { zh: dict, en: dict })`；内部 Locale 类型 `'zh-CN'/'en-US'` 只是我们的归一化表示。
- **locale 运行时的 `translate` 找不到键时"fail loud"返回键本身**：`translated(key) || 本地词典` 这类兜底会被"键本身"这个真值绕过，必须显式 `text === key` 判失败再走本地词典；且 `translated` 调用不要传 params（插值统一由我们做）。
- **`i18n.locale` 必须是 getter**：字段快照在语言切换后保持旧值，格式化函数会一直用初始语言。
- **`ctx.on('locale/change', …)` 直接挂在 ctx 上**（cordis Context 就是 EventEmitter，没有 `ctx.events`）；更稳的是挂 `locale.subscribe(update)`（切换与迟到词典注册都会 bump revision）。
- **投影注册表的冷折叠是单趟**：`buildCell` = `init()` + 逐事件 `apply()`，无回看。种子边界因此用"武装"语义：看到**第一个** `session/end-seed` 之前**一律不计数**；`session/end-seed` 分支必须"first marker wins"（`seedEnd !== null` 即保持原值）——后续标记是 dsh 重启/重放追加的**重种子**边界，前移即静默丢本会话自己的历史（事故见 §6.5）；`foldEvents`/scan 路径必须先预扫**第一个**标记（scan 有 `header.seedLength` 时以它为准——它才是持久的 fork 血缘值）再折叠；整份日志无任何标记 ⇒ 从未 fork ⇒ 从 seq 0 计数（v0.1.0 语义）。注意 dsh `firstLiveSeq` 文档说的"locate the LAST end-seed"是**本进程发布**边界，不是计费边界，勿混用。
- **`mergeSessionValue` 是纯函数**：返回值必须重新赋值（`a = mergeSessionValue(a, …)`），漏掉会静默丢数据——scan.ts 与 index.ts 都踩过。
- **zod v4 的 `z.record` 签名变了**：`z.record(valueSchema)` 在 v4 里被当作 key schema；必须 `z.record(z.string(), valueSchema)`。
- **`SessionId` 是品牌类型**：`readSession/readTitle/coldSnapshot` 拒绝裸 `string`；用 `header.id` 本体，别 `String()`。
- **`@deepseek-ai/cordis` 是 4.x 版本线**（cordis v4 fork，不是 rc.6 号段）；DSH 0.4.0-rc.1 全系 peer 要求 `~4.3.0`，插件 peer/dev 已对齐。
- **投影状态里 `totals` 无 `total` 字段**（四桶即状态，total 是视图层派生）；断言/测试别直接读 `state.totals.total`。
- **TS 经典 JSX transform 需要 `import * as React`**（否则 TS2686 UMD global）；esbuild 产物引用 wrapper 的 `var React`，两者同一模块实例。
- **`node --test` 传目录不识别**：必须传 glob `'tests-dist/**/*.test.js'`（spawnSync 里字符串 glob 由 Node 展开）。
- **`createElement(ClassComp, props, children)` 类型报错时**：把 `children` 声明为可选即可（BoundaryProps）。
- **NODE_AUTH_TOKEN 与 OIDC provenance 互斥**：publish.yml 不设 token，npm 走 OIDC。
- **OIDC Trusted Publishing 必须在 npmjs.com 手动链接 trusted publisher，否则 `npm publish --provenance` 的 PUT 返 404**（真实事故：v0.2.0 tag 推送触发 publish.yml，provenance 签名成功但随后的 `PUT https://registry.npmjs.org/dsh-usage-panel` 报 `404 Not Found — 'is not in this registry'`）。前置条件（manual, once，写在 publish.yml 顶部注释里）：npmjs.com → 包页 → Settings/Publish access → 添加 Trusted Publisher（GitHub Actions，repo=`AlfredChaos/dsh-usage-panel`，workflow=`publish.yml`，environment 留空）。v0.1.0 当时是用 access token 手动发的，OIDC 链接从未真正配过 —— 所以 publish.yml 一直是「绿本地、红 CI」的隐式失效状态，直到 v0.2.0 首次走它才暴露。临时绕过：本地 `npm publish --access public`（**不带 `--provenance`**，provenance 溯源只能在 GitHub Actions 环境生成），但这是偏离 OIDC 架构的一次性手段，且 tarball 不带 provenance。根因修复只能去 npmjs.com 配 trusted publisher。

### 6.5 v0.2.0 事故：last-marker 种子边界在 dsh 重启后丢历史（已修，stateVersion 2→3）

- **现象**：单个长对话反复压缩，dsh 重启后「消耗统计」只剩最新上下文窗口的用量，重启前的全部用量丢失。
- **根因**：dsh `dsh-session` 的 `Session` 构造器对每次 re-seed（**重启重开**即其一：constructor seed = 全量已存日志）都会在已存日志**尾部追加一个新的 `session/end-seed`**（尾已带标记则不重复）。重启 N 次的长对话日志里因此有 N+1 个标记，而**所有前缀都是本会话自己已计费的历史**。面板的"last marker wins"边界（`foldEvents`/scan 预扫 + reducer 分支）把最后一个标记之前的一切当成不可计数的种子历史 → 重启后只剩最后一段。
- **修复**：边界 = **第一个** `session/end-seed`（构造种子/fork 边界），后续重种子标记不移动边界（`first marker wins`）；scan 路径优先 `header.seedLength`（持久 fork 血缘值；0 = 从未 fork = 全量计数，含重种子标记之间的前缀），无 seedLength 的旧 header 才回退第一个标记；新增纯函数 `seedBoundaryOf` 统一两路边界。`PROJECTION_STATE_VERSION` 2→3：v2 checkpoint 可能携带旧规则算出的**偏低**总量，必须整行丢弃重折、不可前向套用。
- **剩余边缘**：投影 unit 只看得到事件、看不到 header——单趟折叠里"标记一直不出现"就无法武装（无标记的全新会话在投影模式计 0，直到第一次重启留下标记；scan 路径经 `seedLength=0` 全量计数，正确）；且无法区分"无头标记的 fork 日志"与"无头标记的重种子日志"，first-marker 语义对后者少计。真实宿主日志带头标记（空种子创建），两路均完全正确；fork 日志必留标记，去重红线不受影响。

### 6.6 刷新并发池与 Fork 会话持久血缘边界彻底修复（已修，stateVersion 3→4）

- **刷新慢根因**：`scanProjection` 与 `scanFallback` 中遍历 session 采用串行 `await`，大量会话时累积巨大 I/O 延迟。
- **Fork Token 错误根因**：`first marker wins` 在处理父会话带有初始 marker（或父会话自身为 fork/已重启）的子会话时，提前在 seq 0 武装，把父会话历史 Token 全部错误算入子会话；且全新未重启动话因无 marker 计 0。
- **修复方案**：
  1. 引入 `mapConcurrent` 并发池（默认 16 并发），在 host 扫描阶段并行拉取 coldSnapshot / readSession，刷新耗时降低 90%+。
  2. `initState` 默认 `seedEnd: 0`，全新会话无需等待 marker 即可实时记账。
  3. `scanProjection` 对 `header.seedLength > 0` 的 Fork 会话直接读取日志并按 `seedLength` 精确剥离父会话历史；普通会话继续走极速 `coldSnapshot`。
  4. 补齐 `scanProjection` 中对 `header.delegationDepth` 的提取与透传。
  5. `PROJECTION_STATE_VERSION` 3→4。

### 6.7 历史日志路由归因与跨工作区子会话

- **现象**：旧 Fork/重放会话可能没有 `request/header` 与 `request/context`，但 `assistant/message.message.source` 仍保存实际 provider/model；只读 request 元数据会产生大额 `unknown` 行。
- **修复**：每个 assistant step 优先读取 `message.source`，再回退到 request 元数据；统计仍覆盖 profile 内全部会话。子会话的工作区归属以自身 `header.cwd` 为准，`parentSession` 仅用于谱系，不把跨工作区子会话移入父项目。
- **红线**：不得为了修复旧日志而写回原始会话、递归读取父谱系，或把缺失模型强行归入某个真实模型；改 reducer 后必须递增 projection state version 触发派生缓存重折。

### 6.8 永久统计账本（revision cache + archive/delete retention）

- `sessionProjectionCache` 只是投影 checkpoint，不能单独保证原始会话删除后统计仍可见；`src/host/history.ts` 的 `usage_stats` 才是独立的历史统计账本。
- 优先使用 `SessionPersistence.list()`（0.1.5-rc.2；旧版为 `listSnapshots()`）返回的不透明 revision，不要为检测 append-only 日志变化而重新读取并 hash 全量事件；revision 变化才允许重算该会话。
- 账本 key 必须包含 `id + createdAt + cwd`，不能只用 SessionId：DSH SessionId 是可复用的 slot，避免新生命周期覆盖旧统计。
- 账本写入必须 fail-soft，且不得响应归档/删除而删除账本行；原始日志只读。首次扫描前已物理删除的会话无法恢复，需在 `turn/end`、`session/flush`、`session/disposed` 边界捕获 live 状态。

### 6.9 DSH 0.1.2-rc.1 迁移

- 实时日志使用 `Session.snapshotEvents()`；持久 Fork 边界来自 `Session.inheritedEventCount` 或 `readSession()` 同一快照的字段，不再读取 `header.seedLength`。
- 投影拆分 `SessionProjectionStateMap` / `SessionProjectionMap`，定义使用 `stateSchema`、`init(header, inheritedEventCount)`、`wire`；状态版本 6 强制重折。
- `coldSnapshot(header, inheritedEventCount, events)` 不再接收 SessionId，调用方提供完整一致快照。
- Client 类型直接引用 Cordis、connection、locale、renderer 与 settings 声明；类型依赖不是额外的运行时 inject 边。

### 6.10 DSH 0.1.5-rc.2 刷新卡顿：revision API 改名

- **现象**：升级到 0.1.5-rc.2 后，首次刷新仍能工作，但后续刷新重新读取所有历史会话，日志量大时 UI 长时间停在「刷新中」。
- **根因**：`SessionPersistence` 把轻量 revision 列表从旧版 `listSnapshots()` 改为 `list()`；插件仍只探测旧方法，导致 revision map 永远为空，`usage_stats` 账本无法命中缓存。
- **修复**：优先调用 `list()`，并保留 `listSnapshots()` 兼容旧宿主；revision 缺失时继续 fail-soft，但不得把它误认为稳定缓存命中。

### 6.11 DSH 0.1.5-rc.2 上游 sessionQuery.readSession seeded constructor 报错降级

- **现象**：后台警告 `X session(s) failed to read (first 3): seeded session constructor seed must equal its inherited prefix`，部分历史派生/Fork/Subagent 会话无法被统计。
- **根因**：`@deepseek-ai/dsh-session-query` 0.1.5-rc.2 的 `readSession(sessionId)` 内部做回放校验时，错误调用了 `Session.create`（该构造器在 `mode === 'snapshot'` 时强制断言 `inheritedEventCount === this.log.length`，只适用于全新种子），而非从磁盘恢复的 `Session.fromRestore`。已落盘且产生后续事件的 seeded 会话必定触发断言失败。
- **修复**：实现 `readSessionLog(sq, persistence, sessionId)` 优雅降级。当 `sq.readSession` 捕获到该特定错误时，降级使用 `sessionPersistence.open(id, 'read')` 直接读取底层事件流（底层为 `Session.fromRestore`，100% 成功），读取完毕立即关闭句柄释放资源；上游未来修复后直接走 `sq.readSession` 正常分支，两端无缝向前向后兼容。

### 6.12 启动与空载 CPU：历史扫描不应无条件预热

- 启动扫描 + 每 10 分钟保鲜 + 16 路冷日志读取会在无人访问统计页时制造解压、对象分配和 GC 峰值；改为 overview 按需扫描、单路处理并让出事件循环，卸载停止新任务并等待在途工作。
- 0.1.7-rc.2 的 query 冷读取会逐会话重新 list 全部历史，并多次 clone / 回放事件。非 live 会话可走只读 persistence 句柄；live 仍优先内存。原始日志、Fork inheritedEventCount 与 revision 缓存口径不变。
- 代价：旧会话首次回填移到首次打开统计页；首次扫描前已删除的原始日志仍无法恢复。不要宣称单路扫描限制了单个大日志的 CPU 使用率。

### 6.13 DSH 0.2.0-rc.2 迁移与 Peer 范围适配

- **现象/背景**：宿主进入 0.2.0-rc.2 时代，DSH 对 `peerDependencies` 进行硬性版本范围检查（DSH-0.2.0-RC1-01）。声明 `^0.1.x` 或不含 prerelease 的 `^0.2.0`（在 `includePrerelease: true` 语义下要求 `>=0.2.0 <0.3.0-0`，拒绝 `0.2.0-rc.2`）都会被宿主静默禁用插件。
- **适配方案**：
  1. `peerDependencies` 中所有 `@deepseek-ai/dsh-*` 包统一升级为 `^0.2.0-rc.2`（涵盖 0.2.0-rc.2 及后续 0.2.x 稳定版/补丁）；`@deepseek-ai/cordis` peer 保持 `^4.0.1` 宽范围兼容。
  2. `devDependencies` 统一锁定 14 项 `@deepseek-ai/dsh-*` 为 `0.2.0-rc.2`，并将 `@deepseek-ai/cordis` dev 提升至 `^4.0.4`（满足 0.2.0-rc.2 子包 `~4.0.4` 的 peer 约束，使 `pnpm peers check` exit 0）；插件自身版本保持 `0.2.0`（不自动 selfbump）。
  3. `pnpm-workspace.yaml` 中 31 项 `minimumReleaseAgeExclude` 同步更新至 `0.2.0-rc.2`。
  4. 新增 `tests/migration.test.ts` 中的 0.2.0-rc.2 peer 与 cohort 回归测试，确保依赖无遗留 0.1.x cohort。
  5. 事件模型（`assistant/chunk`、`assistant/message`、`compaction/summary`、`llm/retry` 等）未发生语义断裂，因此 `PROJECTION_STATE_VERSION` 保持 6，四桶记账、fork 血缘去重、UTC 日桶与原始日志只读红线保持不变。
- **验证边界**：静态类型（`tsc` strict）、纯函数与调度回归测试（86 passed）、构建产物（`build`）、peer 校验（`pnpm peers check`）与打包门禁（`check-pack` 19 files）均已在独立测试环境中验证通过。未在生产 Profile 或启动宿主进程跑真实 provider 流量，记录不扩大宣称未经测试的真实运行时范围。

## 7. 文档同步义务

- 改功能必同步 README.md + README.zh-CN.md（双语等价、口径声明、安装方式不变）。
- 新增依赖/构建步骤 → 更新本文档 §2；新增踩坑 → 更新 §6；发布 → 检查 §3 门禁并核对 iteration-strategy.md 的完成定义。

### DSH 0.3.0-rc.1 迁移

`sessionProjections.register` 必须 await，注册由 fiber 回收。旧 `coldSnapshot` 已删除，冷读改为 `sessionData.open(id, { mode: 'read' })` + `getProjections`。`assistant/attempt` 与 `assistant/message` 内嵌 stream，只有缺少最终 usage 时才回放其中的 usage chunk，避免双计；旧 `assistant/chunk` 仍可读。Zod 与宿主对齐 4.6.6，React 19 使用 `React.JSX`。

### DSH 0.4.0-rc.1 迁移

- `connection.rpc.handle(channel, handler)` 移除第三参 `{ authority: 'loopback' }`；handler 实参为 `(endpoint, payload, signal, peer)`，返回异步 disposer（`() => Promise<void>`），卸载时需 await。认证与 Host/Origin 边界由 Connection/WebServer 的 authenticated route 负责。
- DSH 0.4 的 timer 服务改名为 `std:timer`，且本插件扫描已改为按需触发、不再使用 `ctx.interval`；`inject` 只保留 `['connection', 'webServer']`。若保留旧 `'timer'`，整个插件会永久 `pending (waiting for service: timer)`，页面 RPC 不可用。`cordis-plugin-timer` devDep 与本地 `Context.interval` 增强已删除。
- Cordis 升级至 `~4.3.0`（`pnpm peers check` 清空）；`package-lock.json`（CI `npm ci` 使用）与 `pnpm-lock.yaml` 必须双锁同步。
- 回归测试：`tests/migration.test.ts` 断言 inject 不含 timer、真实 Cordis 下只注入 connection/webServer 即 ACTIVE、RPC 只传两参；`tests/scan-scheduler.test.ts` 断言 handle 调用参数数量为 2。
