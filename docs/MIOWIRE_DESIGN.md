# MioWire 产品与架构详细设计文档

> **文档状态**：Draft v1.0（原地升级蓝图：`MioPipe` → `MioWire`）  
> **技术栈**：Rust + NSH（GPUI 原生桌面壳）+ WinDivert 2.2 + `tokio` / `hyper 1.x` / `tokio-rustls`  
> **定位**：面向 Windows 开发者与测试/网络工程师的一体化原生工作台 —— **内核级弱网流控 × 全协议 MITM 抓包 × CyberAPI 风格原生接口调试 × AI Agent 协作**。

---

## 目录

1. [产品定位与核心差异化](#1-产品定位与核心差异化)
2. [原地升级更名与迁移方案（Phase 0）](#2-原地升级更名与迁移方案phase-0)
3. [信息架构与 Apple HIG / Reqable / CyberAPI 交互规范](#3-信息架构与-apple-hig--reqable--cyberapi-交互规范)
4. [抓包与 API 引擎架构（Rust）](#4-抓包与-api-引擎架构rust)
5. [跨模块联动与高级调试能力](#5-跨模块联动与高级调试能力)
6. [AI Local API + Skill 联动扩展](#6-ai-local-api--skill-联动扩展)
7. [分阶段实施路线图、验收标准与风险控制](#7-分阶段实施路线图验收标准与风险控制)

---

## 1. 产品定位与核心差异化

### 1.1 为什么从 MioPipe 升级为 MioWire

当前 `MioPipe` 已经具备完善的内核级流量控制与监控骨架：
- `crates/miopipe-engine`：WinDivert 2.2 L3/L4 实时整形引擎（令牌桶上传/下载限速、固定延迟、随机抖动、常规丢包/突发型丢包、父子进程链归属、Wirefilter Schema、免 UAC 计划任务助手）。
- `crates/miopipe-daemon`：独立提权守护进程（`windows_subsystem = "windows"` 无黑框、256-bit Token 鉴权、500ms 父进程 Watchdog、退出即全量释放 WinDivert）。
- `ext/miopipe-native`：NSH 原生桥接、ETW / IP Helper 实时进程网速与连接表采集、Official `wirefilter-engine` 解析编译、动态端口 AI Local API + Multi-Client Skill。
- `src/`：Apple HIG 风格高密度 GPUI 桌面界面与 `nsh/updater` 双渠道自更新（Inno Setup 安装包 + Portable ZIP 共享全局数据）。

在此基础上升级为 **MioWire**，补齐「看应用层明文（HTTPS / H2 / QUIC / WS / SSE）」与「主动构造测试请求（CyberAPI / Reqable 风格 API Lab）」，形成业界独一无二的**三合一闭环**：

| 能力维度 | Reqable | CyberAPI | MioPipe (现) | **MioWire (目标)** |
| :--- | :--- | :--- | :--- | :--- |
| 应用层 MITM 抓包（HTTP/HTTPS/H2/WS/SSE） | 支持 | 不支持 | 不支持 | **支持** |
| QUIC / HTTP3 处理 | 降级或 TUN/MITM | 不支持 | 仅底层丢包/限速 | **两阶段支持（一期限流降级至 H2，三期原生 QUIC MITM）** |
| 二级上游代理串联（Clash/v2rayN） | 支持 | 支持 | 无需代理 | **支持（HTTP / HTTPS / SOCKS5）** |
| API 请求测试 / Collections / OpenAPI | 支持（较基础） | **原生 GPUI 强项** | 不支持 | **完整工作台（多标签/环境变量/WS&SSE 控制台）** |
| 内核级全协议弱网模拟（TCP/UDP/QUIC/游戏） | 仅代理层粗粒度模拟 | 不支持 | **WinDivert 强项** | **保留并可与抓包记录一键联动** |
| 默认零侵入（未开启抓包时不改代理/不装证书） | 需依赖代理开启 | 天然零侵入 | **天然零侵入** | **严格解耦：流控、抓包、API Lab 互相独立** |
| AI Local API + Skill 控制 | 不支持 | 不支持 | **支持** | **扩展至抓包分析与 API 自动回归测试** |

### 1.2 三条不可动摇的设计原则

1. **职责彻底解耦，默认零侵入**：
   - 仅使用「API 工作台」或「WinDivert 限速/连接监控」时，**绝不要求安装 CA 证书，绝不接管 Windows 系统代理**。
   - 仅打开「代理抓包」时，如果不开系统流控，**无需管理员权限 / 无需启动提权守护进程**，普通用户权限即可独立完成 HTTP/HTTPS/WS/SSE MITM。
2. **「弱网 × 抓包 × 重放」真正打通**：
   - 在抓包列表右键某条失败请求，可以直接：
     - 发送到 API 工作台调参重放；
     - 为该域名或对应进程一键挂上弱网管道（例如 500ms 延迟 + 10% 丢包），观察客户端超时重试与 WebSocket 断线重连行为。
3. **原生高性能红线**：
   - 主窗口缩至托盘时照旧保持近零 UI CPU 占用；抓包大响应体走磁盘 Spool 落盘 + 虚拟列表分页渲染，万级抓包会话不卡顿、不 OOM。

---

## 2. 原地升级更名与迁移方案（Phase 0）

为确保在当前仓库（`D:\program\rust\miopipe`）平滑完成从 `MioPipe` 到 `MioWire` 的升级，同时不丢失老用户已有规则、管道与 AI API 配置，Phase 0 先完成完整重命名与单向兼容迁移：

### 2.1 标识符与仓库映射表

| 项目 | 现值（MioPipe） | 升级后（MioWire） | 说明 |
| :--- | :--- | :--- | :--- |
| 产品显示名 | `MioPipe` | `MioWire` | 窗口标题、托盘、安装包、文档 |
| `nsh.json` -> `id` | `com.miopipe.app` | `com.miowire.app` | NSH 应用标识与存储命名空间 |
| GitHub 仓库 | `821869798/miopipe` | `miowire/miowire` | 迁移至 `miowire` 组织仓库 |
| Release 命名 | `MioPipe-<ver>-windows-*` | `MioWire-<ver>-windows-*` | Inno Setup 与 Portable ZIP 统一命名 |
| 计划任务名 | `MioPipe-ElevatedDaemon-<SID>` | `MioWire-ElevatedDaemon-<SID>` | 升级时顺便检测并提示迁移/清理旧计划任务 |
| 本地配置目录 | `%APPDATA%\MioPipe\` / `%LOCALAPPDATA%\MioPipe\` | `%APPDATA%\MioWire\` / `%LOCALAPPDATA%\MioWire\` | 启动时自动探测旧目录做单向迁移 |
| Inno Setup `AppId` | `{{B7F4A2D1-6E8C-4D9A-9F3B-4C2E1A8D7F5E}}` | 生成新 GUID（如 `{{E4C9A812-3D71-4B6E-9A40-8F2D6B1E9C3A}}`） | 避免卸载/安装注册表项混淆，安装脚本检测旧版提示覆盖或卸载 |
| Rust Crates | `crates/miopipe-engine`<br>`crates/miopipe-daemon`<br>`ext/miopipe-native` | `crates/miowire-engine`<br>`crates/miowire-daemon`<br>`crates/miowire-proxy` *(新增)*<br>`ext/miowire-native` | 模块边界更清晰：流控、提权守护、MITM/API 代理、NSH 原生桥 |
| AI Skill 目录 | `~/.agents/skills/miopipe` | `~/.agents/skills/miowire` | 支持一键重新部署新 Skill（旧标记保留或协助清理） |
| 环境变量前缀 | `MIOPIPE_*` | `MIOWIRE_*`（向后兼容读取 `MIOPIPE_*` 回退） | 如 `MIOWIRE_AI_API_PORT`、`MIOWIRE_DAEMON_PATH` |

### 2.2 老配置自动迁移策略

- **WebView / NSH 存储与 JSON 配置**：
  - 首次以 `MioWire` 启动时，若 `%APPDATA%\MioWire\` 尚无数据而旧 `%APPDATA%\MioPipe\`（以及旧版 `com.miopipe.app` 数据目录）存在配置，自动执行**只读拷贝迁移**（复制管道、应用列表、Wirefilter 规则、主题/语言偏好、`agent_api.json`），不删除原文件，防止回退需要。
- **计划任务平滑迁移**：
  - 若检测到系统仍存在 `MioPipe-ElevatedDaemon-<SID>` 但不存在 `MioWire-ElevatedDaemon-<SID>`，引导用户一键授权安装新助手并顺手调用旧清理或直接覆盖提示。
- **版本号衔接**：
  - `MioPipe` 已发布 `v0.0.1`、`v0.0.2`；改名为 `MioWire` 后的首个抓包预览版建议直接定为 `v0.1.0`。

---

## 3. 信息架构与 Apple HIG / Reqable / CyberAPI 交互规范

### 3.1 顶层三模式切换 + 模式专属侧边栏（参考 `MyDouyin` `appMode` × Apple HIG）

借鉴 `MyDouyin` 将顶层产品面抽离为独立模式（`appMode`）的实践：不在单一侧边栏塞入全部模块，而是在侧边栏顶部放置紧凑的 **三段模式切换器（`流控` | `抓包` | `接口`）**。**每种模式完全独占左侧导航栏，同时对应引擎在后台独立保持运行**（运行中的模式在切换胶囊旁显示微缩状态点）：

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [●] MioWire                                      [当前模式快速操作 / 计数] │
├───────────────────────────┬────────────────────────────────────────────────┤
│ [ 流控 | 抓包 | 接口 ]     │                                                │
│ ───────────────────────── │                                                │
│  (随上方模式动态切换整条   │              主工作区（Workspace）               │
│   专属侧边栏结构与页签)    │                                                │
│                           │                                                │
│ ───────────────────────── │                                                │
│ [当前模式引擎状态条] [⚙ 设置]│                                                │
└───────────────────────────┴────────────────────────────────────────────────┘
```

#### 三种模式的专属侧边栏职责划分

1. **模式 1：`流控`（Shaping — 保留 MioPipe 纯净布局）**
   - **专属侧边栏**：`概览`、`管道`、`应用`、`规则`、`连接`（沿用 `NAV_ITEM_HEIGHT = 35` + Spring 选中胶囊，不引入任何抓包/API 噪音）。
   - **底栏状态**：WinDivert 流控主开关（含直通/倒计时快捷菜单）与实时全局上下行网速。

2. **模式 2：`抓包`（Capture — Reqable 专属工作台）**
   - **专属侧边栏上半区（子页签）**：
     - `流量流 (Flows)`：实时 HTTP/HTTPS/WS/SSE 瀑布流
     - `重写 / Mock`：自动改包与本地 Mock 规则
     - `断点 (Breakpoints)`：拦截编辑放行队列
     - `已保存会话`：导出的 HAR / 历史抓包快照
   - **专属侧边栏下半区（位于 `流量流` 时展示，支持折叠）**：
     - **快捷范围树（域名树 / 进程树 / 协议与状态分类）** 直接放在专属侧边栏内，点击某域名或某进程即过滤主区瀑布流，为右侧主工作区腾出完整横向宽度。
   - **底栏状态**：MITM 抓包代理主开关（显示 `:9080`、系统代理徽章、上游代理与 CA 证书状态点）。

3. **模式 3：`接口`（API Lab — CyberAPI 专属工作台）**
   - **专属侧边栏**：
     - **顶部环境栏**：工作区切换 + 环境切换（`Dev` / `Staging` / `Prod`）+ `[+] 新建` / `导入 (cURL / OpenAPI)`；
     - **紧凑分段开关**：`集合 (Collections)` | `历史 (History)` | `变量 (Env)`；
     - **主体目录树**：整条侧边栏空间全部交给多级集合文件夹与带彩色 Method 标签的接口列表（支持模糊搜索过滤与右键管理）。
   - **底栏状态**：请求链路模式切换（`经过 MioWire 抓包/弱网` 或 `直连上游`）。

> **全局 `设置` 入口（方案 A：左下角固定常驻）**：无论处于哪个模式，侧边栏左下角（紧贴底栏状态卡下方）始终固定常驻一行 `⚙ 设置` 入口（支持 `Ctrl+,` 快捷键与新版本提示红点）。点击打开分段式设置中心（`通用`、`驱动与权限`、`抓包与证书`、`AI 接口`、`更新与关于`），不打断后台运行的引擎，也不丢失当前模式的工作上下文；点击任意模式切换或侧栏菜单即可原路退出设置。
>
> **分期裁剪说明**：一期（Phase 1）优先上线 **两模式切换（`流控` | `抓包`）** 与左下角常驻 `设置`，聚焦抓包与弱网打通；「`接口`（API Lab）」模式留待后续 Phase 2 扩展，避免战线过长。

### 3.2 「抓包模式」主工作区设计（两栏高密度流 + 检查器）

由于域名/进程范围树已融入「抓包模式」专属侧边栏，主工作区只需采用宽敞的 **「列表 + 详情」左右双栏（或宽窄自适应上下分栏）**：

```text
+----------------------------------------------------------------------------------+
| [● 录制中/暂停] [清空] | 系统代理 ✓ | 端口:9080 | 上游: Clash :7890 | [CA 证书]  |
+----------------------------------------------------------------------------------+
| 过滤: method:POST && status>=400 && host ~ "*.api.com"          [Wirefilter 语法] |
+----------------------------------------+-----------------------------------------+
| 请求瀑布流表 (虚拟滚动 60fps)           | 详情检查器 (Inspector)                   |
| #   Method Status   Host    Path  Time | POST https://api.xxx/v1/chat            |
| 101 GET    200      a.cn    /u    12ms | 200 OK · 142ms · TLS1.3 · H2 · node.exe |
| 102 POST   200      a.cn    /chat 1.2s ├─────────────────────────────────────────┤
| 103 WSS    101      a.cn    /ws   LIVE | [概览] [请求] [响应] [Messages] [耗时]   |
| 104 GET    499      c.io    /img  FAIL | ┌─ Headers (24) ──────────────────────┐ |
| 105 H3->H2 200      g.co    /q    84ms | │ content-type: application/json        │ |
|                                        | └─────────────────────────────────────┘ |
|                                        | ┌─ Body [Pretty | Raw | Hex | Preview]┐ |
|                                        | │ { "model": "...", ... }             │ |
|                                        | └─────────────────────────────────────┘ |
|                                        | 底部快捷联动：                           |
|                                        | [编辑重发] [存到接口集] [对此应用/域名限速]|
+----------------------------------------+-----------------------------------------+
```

#### 3.2.2 关键人机交互细节

1. **零误导状态标识**：
   - 每条记录使用紧致徽标标注真实传输栈：`HTTP/1.1`、`H2`、`H3→H2`（降级）、`H3`（原生 QUIC）、`WS`、`SSE`、`TUNNEL`（未解密透传，如遇到 SSL Pinning）。
   - 未解密透传请求明确标灰并提示原因（例如 `CA 未信任 / SSL Pinning 跳过`），并提供一键加入「域名透传白名单」。
2. **专属 WebSocket & SSE 消息视图（Messages Tab）**：
   - **WebSocket (`ws`/`wss`)**：在单条连接的详情页 `Messages` 标签内，按时间轴展示双向帧（`↑ 发送` 绿色箭头 / `↓ 接收` 蓝色箭头）、Opcode（Text / Binary / Ping / Pong / Close）、字节数与毫秒时间戳；支持按方向与文本过滤、单帧 JSON 格式化与 Hex 查看。
   - **SSE (`text/event-stream`)**：流式响应实时增量刷新（不用等连接关闭才能看到内容），同时提供：
     - **Event Stream 视图**：逐条解析 `id` / `event` / `data` / `retry`；
     - **聚合预览视图（适配 LLM / OpenAI 格式）**：若检测到 `data: {"choices":...}` 等常见流式 JSON chunk，可选切换合并正文预览。
3. **高密度列表与右键联动菜单**：
   - 右键任意抓包条目支持：
     - `发送到接口调试 (Edit & Replay)`
     - `保存到接口集合 (Save to Collection)`
     - `复制为 cURL` / `复制为 Wirefilter 过滤条件`
     - `对该进程添加流控/弱网规则`（直接跳转到应用与规则抽屉并预填进程路径）
     - `对该域名添加重写 / Mock 规则`
     - `加入证书透传名单 (Bypass MITM)`
4. **顶部 Filter Bar 统一语法**：
   - 既支持简单关键词模糊搜索（如输入 `login 500`），也支持复用 MioPipe 现有的 **Cloudflare Wirefilter** 语法子集（如 `http.host ~ "*.example.com" && http.status >= 400 && proc.name == "cursor.exe"`），与流控规则完全同一套心智模型。

### 3.3 「接口模式」主工作区设计（CyberAPI 风格多标签工作台）

由于接口集合树 / 历史 / 变量切换已在「接口模式」专属侧边栏完成，主工作区 **100% 留给多标签页请求编辑器与响应/长连接控制台**：

```text
+----------------------------------------------------------------------------------+
| [Tab1: POST /v1/chat*]  [Tab2: GET /users]  [Tab3: WSS /live]  [+]               |
+----------------------------------------------------------------------------------+
| [POST ▾] [ https://{{host}}/v1/chat/completions          ] [发送 ⌘↵] [保存 ⌘S]   |
├────────────────────────────────────────┬─────────────────────────────────────────┤
| Params | Headers | Auth | Body | 设置  │ Response · 200 OK · 318ms · 4.2 KB      │
| • [none] form json xml raw binary      │ Pretty | Raw | Headers | Cookies | 耗时  │
| 1 {                                    │ {                                       │
| 2   "model": "{{model}}",              │   "id": "chatcmpl-...",                 │
| 3   "stream": true                     │   "choices": [...]                      │
| 4 }                                    │ }                                       │
├────────────────────────────────────────┴─────────────────────────────────────────┤
| 链路状态: ✓ 经过 MioWire 抓包通道 (如已开启流控则同步受弱网管道约束)               |
+----------------------------------------------------------------------------------+
```

- **多协议一等公民**：请求类型直接支持 `HTTP/1.1`、`HTTP/2`、`HTTP/3`（可选）、`WebSocket`（交互式发帧/收帧控制台）、`SSE`（实时事件流 + 自动重连检测）。
- **轻量实用功能集**：
  - **平铺通栏地址 + 下方分栏双基线工作台（CyberAPI × Reqable 风格）**：取消多层卡片边框嵌套，顶栏标签下方首先铺开**通栏可编辑请求标题与统一 URL Omnibox**（`Method | 全宽 URL | 抓包镜像 | 独立发送按钮`），确保长 URL 一览无余；其下方才开始 `UiSplitPaneGroup` 请求/响应分栏，两侧的 `Params / Body / Headers / Auth / 断言 / 脚本 / 文档` 与 `响应体 / Headers / Cookies / 实际请求 / 控制台 / 耗时`（含空态栏）同处 `34px` 水平基线对齐。
  - **零代码声明式断言与 JSON Tree 提取**：支持 `Status` / `JSONPath` / `Header` / `Body` / `耗时` 实时断言，以及 **JSON Tree 树形视图**（右键或行内一键复制 JSONPath、添加断言或提取至会话级运行时变量 `apiRuntimeVars`）；请求体支持 `//` 行注释并在发包时自动剥离。
  - **环境变量体系、矩阵对比与生产防误触**：Global + Environment（Dev / Staging / Prod 语义色点 + `矩阵对比`）+ 会话级运行时变量隔离 + 生产环境写请求确认保护 + Postman Environment JSON 一键导入。
  - **实际发出报文（Wire）与历史 Diff**：`实际请求` 视图展示合并变量/Auth/Cookie/脚本修改后的真实报文（含远端 IP、TLS 套件与敏感头遮罩显隐）；单接口响应历史快照与按行 Diff 对比。
  - **导入导出与安全导航**：粘贴 `curl` 秒级解析为完整请求；支持 **OpenAPI 3.0 / 3.1** 与 **Postman v2.1** 导入，支持 `Ctrl+K` 命令面板、10 秒删改撤销，以及抓包通道联动。

### 3.3.1 「接口调试」动效清单（Motion Inventory）

| 界面元素 | 触发机制 | 物理动效规范 | 时长与缓动 / 减动效降级 |
| :--- | :--- | :--- | :--- |
| 模式图标 `AnimatedSendIcon` | 切换至「接口调试」(`Ctrl+3`) 或重点击菜单项 | `timing(1, 150ms)` 轻微向右上起飞偏移，随即 `spring(0, damping: 14, stiffness: 280)` 回弹落位 | ~320ms；`reduceMotion()` 开启时跳过动画直接静态定位 |
| 页面与二级回跳过渡 `UiPageTransition` | 模式切换、`发送到接口调试` 联动跳转或 `← 返回抓包` | 横向轻量位移动效 + 透明度淡入 | `MOTION_SPRING.selection`；`reduceMotion()` 直接切换 |
| 发送 / 连接确认态反馈 | HTTP 请求发送中 / WebSocket 建连与断开 / cURL 复制 | 主按钮脉冲与图标切换（`send` -> `x` 取消）、标签状态点颜色过渡 | 150ms `transition-all` |
| 分栏调节手柄 & 标签栏 | `UiSplitPaneGroup` 左右 / 上下分栏切换及多标签页新建/关闭 | 即时零延迟句柄跟随，底部状态点与环境变量切换无卡顿 | 零阻塞同步响应（`120fps`） |

### 3.4 全局快捷键体系

| 动作 | 快捷键 | 作用域 |
| :--- | :--- | :--- |
| 切换模式（流控 / 抓包 / 接口） | `Ctrl + 1` / `Ctrl + 2` / `Ctrl + 3` | 全局 |
| 打开设置中心 | `Ctrl + ,` | 全局 |
| 沿返回栈回到上一模式/页面 | `Alt + Left` / `Ctrl + [` | 跨模式跳转后 |
| 开始 / 暂停抓包 | `Ctrl + Shift + R` | 抓包模式 |
| 清空抓包列表 | `Ctrl + K` | 抓包模式 |
| 聚焦过滤栏 | `Ctrl + L` / `Ctrl + F` | 全局 / 抓包模式 |
| 发送当前请求 | `Ctrl + Enter` | 接口模式 |
| 新建请求标签页 | `Ctrl + T` | 接口模式 |
| 保存到集合 | `Ctrl + S` | 接口模式 |
| 抓包条目编辑重发 | `Ctrl + E` | 抓包选中行 |
| 全局切换流控开关 | `Ctrl + Alt + S` | 全局 |

---

## 4. 抓包与 API 引擎架构（Rust）

### 4.1 整体进程与模块拓扑

```mermaid
flowchart LR
    subgraph Apps["用户程序 (Browser / Electron / CLI / Game)"]
        A1["走系统代理流量"]
        A2["不走代理应用 (WinDivert 强制接管)"]
    end

    subgraph AppProc["MioWire 主进程 (普通用户权限)"]
        UI["NSH GPUI 界面 (抓包/API/流控)"]
        Bridge["ext/miowire-native (NSH 模块 + AI API)"]
        Proxy["crates/miowire-proxy (MITM 代理 + HTTP/WS/SSE 客户端)"]
        Store["Spool 缓存与 SQLite/JSON 集合存储"]
    end

    subgraph DaemonProc["crates/miowire-daemon (提权进程 · 按需启动)"]
        WD["WinDivert 2.2 (流控整形 / UDP 443 降级 / 透明重定向)"]
    end

    subgraph Outbound["出口路径"]
        Direct["直连目标服务器"]
        Upstream["二级上游代理 (Clash / Mihomo / v2rayN :7890)"]
    end

    A1 -->|"127.0.0.1:9080"| Proxy
    A2 -->|"Phase 3 WinDivert 重定向"| WD
    WD -->|"转发至本地透明端口"| Proxy
    Proxy -->|"GetExtendedTcpTable PID 反查"| Bridge
    Proxy -->|"事件流推送 (<=60fps 批量)"| UI
    Proxy <-->|"大 Body 读写"| Store
    Proxy -->|"直连"| Direct
    Proxy -->|"HTTP CONNECT / SOCKS5"| Upstream
    Upstream --> Direct
```

**关键架构决策**：
- **MITM 代理与 API Client 放在主进程（或独立非提权子线程组 `miowire-proxy`）**：完全不用管理员权限即可运行 HTTP/HTTPS/WS/SSE 抓包、系统代理接管和 API Lab，只有使用 **WinDivert 弱网流控 / UDP 443 强降级 / 透明按进程接管** 时才唤醒 `miowire-daemon`。

### 4.2 核心技术选型（`crates/miowire-proxy/Cargo.toml`）

| 职责 | 选型（Rust Crate） | 理由 |
| :--- | :--- | :--- |
| 异步运行时 | `tokio` (`rt-multi-thread`, `net`, `sync`, `time`, `fs`) | 成熟稳定，完美支撑高并发长连接、WS 与 SSE |
| HTTP/1.1 & H2 服务端/客户端 | `hyper` (`1.x`) + `hyper-util` | 零拷贝、精准保留原始 Header 大小写与顺序、原生支持 H2 多路复用与 HTTP Upgrade |
| TLS 终止与上游握手 | `tokio-rustls` + `rustls`（`ring` / `aws-lc-rs`）+ `webpki-roots` | 纯 Rust 内存安全，无 OpenSSL DLL 打包烦恼，支持 ALPN `h2` / `http/1.1` 精确协商 |
| 动态证书签发 | `rcgen` + `moka` / `lru` 内存缓存（按 SNI 缓存 2000 个 Leaf 证书） | 首次握手生成证书 ~1ms，复用后微秒级，支持 SAN 多域名与 IP 证书 |
| WebSocket | `tokio-tungstenite` / `fastwebsockets` | 支持 `Sec-WebSocket-Extensions`、压缩帧（`permessage-deflate`）及帧级双向透传 |
| 压缩解码 | `flate2` (gzip/deflate) + `brotli` + `zstd` | 自动识别 `Content-Encoding` 用于前端 Pretty Preview，同时保留原始压缩字节用于精确字节数与重传 |
| 上游代理 | `tokio-socks`（SOCKS5/4a）+ 自研 `CONNECT` 握手 | 支持无认证与用户名密码认证，支持复用 HTTP/HTTPS/SOCKS5 上游池 |
| 统一脚本沙箱（Phase 2） | `quickjs-jit (=0.14.2)` | 与 NSH UI 运行时（`nsh-js 0.9.0`）锁定同版 QuickJS，Cargo 静态去重 `0` 额外引擎体积膨胀；独立懒加载 `Runtime`/`Context` 仅 ~300–600 KB 内存，带内存上限与超时中断 |
| 原生 QUIC（Phase 3） | `quinn` + `h3` + `h3-quinn` | 配合 WinDivert UDP 重定向实现 HTTP/3 MITM 与 API Lab HTTP/3 发包 |

### 4.3 QUIC（HTTP/3）两阶段处理方案

1. **Phase 1：智能降级（100% 稳定、零证书兼容性坑）**
   - **代理层**：在捕获的 HTTP/1.1 与 HTTP/2 响应中，若开启「QUIC 自动降级抓包」开关，主动剥离响应头中的 `Alt-Svc`（防止浏览器/客户端从 H2 升级到 UDP 443 HTTP/3）。
   - **内核辅助层（当流控守护进程已激活时可选开启）**：在 WinDivert 过滤路径中针对非豁免的 `udp.DstPort == 443` 发送/转发执行可配置策略（返回 ICMP Port Unreachable 或直接丢弃首包），促使 Chrome / Edge / Electron / curl 在 **0~5ms** 内按 Happy Eyeballs 规范无感退回 TCP HTTP/2，从而让 MITM 抓包覆盖到所有原本走 HTTP/3 的站（如 Google、Cloudflare、Bilibili 等）。
   - 记录标记：被降级捕获的流量在列表中可标识（或在设置中随时关闭降级开关恢复纯 HTTP/3 直连）。
2. **Phase 3：真 QUIC / HTTP/3 MITM 抓包**
   - 通过 `miowire-daemon` 的 WinDivert 拦截指定进程或全局 `UDP 443` 流量，改写目标端口重定向至本机 `quinn` QUIC 服务端端口（并维护 NAT 映射表还原真实源五元组）。
   - `quinn` 使用同一张 MioWire Root CA 动态签发目标 SNI 证书与客户端完成 TLS 1.3 / QUIC 握手，再通过 `h3` 解码 HEADERS/DATA 帧记录明文，并通过真实上游（直连或 SOCKS5 UDP Associate）转发给目标服务器。

### 4.4 Root CA 证书安全与生命周期

- **绝不在代码或仓库硬编码私钥**：每位用户首次启用 HTTPS 解密时，在本地 `%APPDATA%\MioWire\certs\` 生成高强度 ECDSA P-256（或 RSA-2048）Root CA 私钥与自签名根证书（有效期 10 年，组织名 `MioWire Local Proxy CA`）。
- **一键安装 / 状态巡检 / 一键卸载**：
  - 使用 Windows 原生 CryptoAPI（`CertOpenSystemStoreW("ROOT")` / `CertAddEncodedCertificateToStore` 或 `certutil -user -addstore Root`）安装至**当前用户受信任的根证书颁发机构**（避免全局污染其他 Windows 用户，且安装仅弹一次标准 Windows 证书确认框，无需管理员提权也可装在当前用户区）。
  - 提供「导出 `.cer` / `.pem`」用于浏览器（Firefox 独立证书库）、模拟器或命令行（`NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE` / `REQUESTS_CA_BUNDLE` 一键复制环境变量指令）。
- **SSL Pinning 保护与智能 Bypass**：
  - 维护「HTTPS 透传名单（Bypass List）」，支持域名通配符（如 `*.apple.com`, `*.icloud.com`, `*.1password.com`）与进程名。
  - **自动降级保护**：当某域名在最近 3 次尝试均在 TLS ClientHello 之后立刻收到客户端 `UnknownCA` / `BadCertificate` Alert 或连续断连时，前端弹出轻量提示询问「检测到该域名可能启用了证书锁定，是否加入透传白名单？」，避免把常用客户端搞断网。

### 4.5 二级上游代理（Upstream Proxy）与系统代理自恢复

- **串联设计（彻底解决 Clash / Mihomo / v2rayN 共存问题）**：
  - 支持配置上游代理模式：
    1. `直连`（不走上游）；
    2. `遵循系统原有代理`（开启抓包前先读取系统原本配置的上游端口并自动串联）；
    3. `自定义上游`（HTTP / HTTPS / SOCKS5，支持 `host:port` + 账号密码，内置 **常见端口快速探测按钮**，例如扫描本机 `7890 / 7897 / 10808 / 10809 / 1080` 是否在监听）。
  - **防死循环（Loop Prevention）**：若上游端口在本机（`127.0.0.1`），绝对禁止上游指向 MioWire 自身监听端口，且标记发往上游套接字的 Socket（或通过进程 PID 识别）不被 WinDivert 透明代理再次拐回。
- **系统代理安全自恢复**：
  - 开启系统代理前将 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings` 中的原始 `ProxyEnable`、`ProxyServer`、`ProxyOverride` 快照保存到 `%LOCALAPPDATA%\MioWire\proxy_backup.json`。
  - 修改后立即调用 WinINet `InternetSetOptionW(..., INTERNET_OPTION_SETTINGS_CHANGED / INTERNET_OPTION_REFRESH)` 让浏览器秒级生效。
  - **异常崩溃自恢复**：正常退出、托盘退出、Panic Hook 均立即还原备份；若发生断电/强杀，`proxy_backup.json` 中保留 `dirty = true`，下次打开 MioWire 自动检测并还原干净的系统代理状态（不会让用户重启后“上不了网”）。

### 4.6 进程归属反查与大载荷落盘

- **毫秒级进程关联**：
  - 客户端连入 `127.0.0.1:<proxy_port>` 时获取对端 `(peer_ip, peer_port)`，在 Windows 上调用 `GetExtendedTcpTable(AF_INET / AF_INET6, TCP_TABLE_OWNER_PID_ALL)` 精准匹配 `local_addr == 127.0.0.1 && local_port == peer_port && remote_port == proxy_port`，直接拿到来源 `PID` 与进程可执行文件路径，结合现有 `win_probe` 的进程缓存与图标提取，在列表里直接显示是谁发的包（例如 `chrome.exe`、`node.exe`）。
- **防 OOM 存储设计（环形缓冲 + Spool 落盘）**：
  - 内存中只保存最近 `N` 条（默认 5,000 条）抓包会话的**轻量元数据**（ID、时间戳、Method、URL、状态码、总耗时、传输层标记、进程名/PID、Body 大小）与当前视图所需文本。
  - 当单条 Request 或 Response Body 超过 `64 KB`（如下载包、图片、视频流、大 JSON）或总缓存超出内存阈值时，异步流式写入 `%LOCALAPPDATA%\MioWire\capture_spool\<session_id>\` 临时块，前端滚动列表永不卡顿，查看详情时按需解码预览；退出或清空列表时自动回收临时文件。

### 4.7 WinDivert 按应用透明抓包（Phase 3）

解决大量 CLI（`git`、`curl`、`pip`）、游戏客户端、部分桌面应用（默认忽略系统代理）的抓包难题：
- 用户在「抓包目标」中勾选指定进程或应用分组（如 `MyGame.exe` 或 `python.exe`）。
- `miowire-daemon` 的 WinDivert 在 `NETWORK` 层拦截匹配目标进程 PID（通过 `FLOW` 层表关联）且目的端口为 `80 / 443 / 自定义端口` 的 SYN/数据包，通过轻量用户态 NAT 重写目的地址到本机 `miowire-proxy` 的透明监听端口（同时支持 TLS SNI 解析非标端口 HTTPS），实现**零配置代理、对目标程序完全透明的指定进程抓包**。

### 4.8 跨平台架构分层（Windows / macOS / Linux）

NSH 桌面壳（GPUI）与 `miowire-proxy` 核心协议栈天然支持 **Windows / macOS / Linux** 三端运行。为保证后续扩展 macOS 与 Linux 时无需重写业务逻辑，所有平台相关代码严格收口在 4 个 `#[cfg(target_os = ...)]` Trait 抽象层（`platform/`）之后，其余上层抓包引擎、Wirefilter 解析、AI Local API、Spool 存储与前端界面保持 **100% 跨平台共享**：

| 抽象 Trait | 核心职责 | Windows（当前） | macOS（后续） | Linux（后续） |
| :--- | :--- | :--- | :--- | :--- |
| `PlatformProxyConfig` | 备份、修改并崩溃自恢复系统代理 | 注册表 `Internet Settings` + WinINet `InternetSetOptionW` | `networksetup -setwebproxy` / `-setsecurewebproxy` | GNOME `gsettings` / KDE / 环境变量导出 |
| `PlatformCertStore` | 安装、校验并卸载 Root CA 证书 | Windows `CurrentUser\Root` (`certutil` / CryptoAPI) | `security add-trusted-cert`（用户钥匙串） | `update-ca-certificates` / `trust anchor` |
| `PlatformProcessLookup` | 根据 loopback 源端口反查进程 PID 与名称 | `GetExtendedTcpTable(TCP_TABLE_OWNER_PID_ALL)` | `libproc` (`proc_pidinfo` socket table) / `lsof` | `/proc/net/tcp{,6}` + `SOCK_DIAG` netlink |
| `PlatformShaperBackend` | 底层限速、丢包、延迟与透明重定向 | **WinDivert 2.2**（+ 计划任务免 UAC 守护） | `pfctl` + `dummynet`（或 NetworkExtension） | `tc` (HTB/netem) + `nftables` / eBPF |

---

## 5. 跨模块联动与高级调试能力

所有跨模式跳转均复用并扩展现有的左上角返回栈（`navBackStack`，记录 `{ mode, tab, selectedId }`）。例如从「抓包模式」跳往「接口模式」编辑重发或跳往「流控模式」挂载弱网时，左上角自动出现 `← 返回抓包`，改完参数一点即原路返回原抓包上下文，体验连贯不迷路。

### 5.1 「抓包 ↔ API Lab」一键流转

- **Capture → 接口模式**：
  - **编辑并重放**：自动切至「接口模式」，将抓取的 HTTP/HTTPS/WS/SSE 请求完整（含 Header、Query、JSON/Form/Raw Body）填入新建临时标签页，左上角提示 `← 返回抓包`。
  - **转为正式用例**：支持自动提取公共 Host 替换为当前环境 `{{base_url}}`，直接归档到指定 Collection 文件夹。
- **接口模式 → 抓包模式**：
  - 在接口请求栏底部提供轻量开关「**经过 MioWire 抓包通道**」，开启时接口模式发出的调试请求会带着 `MioWire` 来源标记出现在抓包瀑布流与耗时统计中，便于对照客户端原请求与修改后请求的差异。

### 5.2 「抓包 ↔ 流控模式」精准弱网注入（核心亮点）

- 在抓包列表右键或详情检查器底部点击 **「对此应用注入弱网」**：
  - 自动切换至「流控模式 → 应用/规则」，左上角出现 `← 返回抓包`；若已有匹配该进程的应用规则则直接定位展开，否则预填进程路径创建规则并直接选择预设管道（如「弱网 3G」、「高丢包 10%」、「限速 50 KB/s」）。
- **按域名 / 端口局部弱网**：
  - 点击「**仅对此目标 Host/IP 注入弱网**」，自动生成精确的 Wirefilter 表达式规则（例如 `ip.dst == 203.0.113.10 && tcp.dstport == 443` 或结合进程名），**只卡住一个接口域名而不影响整台电脑或同一进程的其他业务请求**！

### 5.3 重写 / Mock（Rewrite）与断点（Breakpoint）

在 Phase 2 后期 / Phase 3 引入 Reqable 级改包能力，且**统一采用 Wirefilter + URL 通配符匹配规则**：

1. **Rewrite / Local Mock（无停顿自动改包）**：
   - 支持动作：`修改/增删 Request Header`、`修改 Response Header`、`重定向 URL`、`本地 JSON 文件或脚本直接 Mock 返回（不经过真实上游，直接模拟 500/502/超时/新字段）`。
   - 典型用法：前端开发无需等后端上线，抓一次旧接口返回，右键 `创建 Mock 规则` 改几个 JSON 字段即刻生效。
2. **Breakpoint（交互式断点拦截）**：
   - 当请求或响应命中设定断点规则时，暂停该条 HTTP 事务并在「网络抓包」顶部出现待放行队列徽章；开发者可实时编辑 Query、Headers、状态码、JSON Body 后点击 **放行（Execute）** 或 **中止（Abort / 返回 502）**。

### 5.4 统一轻量脚本引擎（`quickjs-jit` 沙箱：接口调试刚需 + 抓包进阶改包）

与 Phase 2「接口调试（API Lab）」同步交付统一的轻量化 JavaScript 脚本系统，避免引入 Python/Node 外部运行时依赖：

1. **80 / 20 分层职责**：
   - **80% 高频静态改包 → 声明式 Rewrite / Local Mock**：改头、重定向 URL、返回本地 Mock JSON 或 `500/502` 状态码，直接通过可视化规则零代码配置，执行延迟接近零。
   - **20% 动态编程场景 → 统一 JS 脚本钩子（接口调试刚需）**：
     - **接口调试刚需场景**：`preRequest(ctx)` 在发包前动态计算时间戳、Nonce、HMAC-SHA256 / MD5 签名或加密 Payload 并写入 Header/Query/Body；`postResponse(ctx)` 解析登录/鉴权返回 Token 自动写入 `ctx.env.set("token", ...)` 串联后续请求，以及基于 `ctx.expect(...)` 编写响应断言与耗时校验。
     - **抓包进阶改包场景**：复用同一套沙箱 API 与代码编辑器，在抓包侧提供 `onRequest(ctx)` / `onResponse(ctx)` 钩子（按域名/URL/Wirefilter 命中后执行），直接改写明文 HTTP/HTTPS 请求响应或返回本地自定义 Mock。
2. **复用 NSH QuickJS 的编译去重与运行时严格隔离**：
   - **编译链零膨胀**：NSH（`nsh-js 0.9.0`）底层即依赖 `quickjs-jit (=0.14.2)`；`miowire-proxy` 与接口执行器显式对齐同一版本，Cargo 在最终二进制中只保留一份 QuickJS 代码段（`0` 额外引擎二进制体积）。
   - **实例与线程强隔离**：绝不共享主界面 UI 线程的 JS `Context`，防止死循环脚本冻结界面或访问 UI 内部模块；在后台工作线程按需懒加载独立 `quickjs-jit` 沙箱实例：
     - **零闲置开销**：未启用脚本或未命中脚本规则时不创建 `Runtime`，`0` 常驻内存与执行损耗；启用后单沙箱仅占约 `300–600 KB` 内存。
     - **安全与资源红线**：强制设置单实例内存上限（如 `16 MB`）与 CPU 中断超时（抓包在线 Hook 限时 `100 ms`，接口调试前置/后置脚本限时 `3000 ms`），沙箱内仅暴露受控的 `ctx.request`、`ctx.response`、`ctx.env`、`ctx.crypto`（HMAC/SHA256/MD5/AES/Base64）、`ctx.expect` 与 `console.log`，禁止访问任意文件系统或拉起子进程。

---

## 6. AI Local API + Skill 联动扩展

延续 [agent_api.rs](file:///D:/program/rust/miopipe/ext/miowire-native/src/agent_api.rs) 已建立的统一 `/api/ai/invoke` 范式（`127.0.0.1:47320-47329` 动态回环端口、防 DNS Rebinding Host 校验、`mode=dryRun` 预检、操作审计历史窗口、`~/.agents/skills/miowire/SKILL.md` 超薄技能），共规划三组能力：

### 6.1 统一能力规划（22 项流控 + 7 项抓包已接入，Phase 2 扩展接口调试）

| 模块 | 能力名称（`POST /api/ai/invoke`） | 阶段与状态 | 安全与脱敏边界 |
| :--- | :--- | :--- | :--- |
| **网络流控（22 项）** | `get_status` / `set_engine_state` / `list_pipes` / `create_pipe` / `add_app` / `create_rule` / `list_connections` / `trace_connection` 等 | **已上线** | 高危删改与 `block` 标记 `dangerous: true`，默认保持 `bypassLan`/`bypassDns` |
| **网络抓包（7 项）** | `get_capture_status` / `set_capture_state` / `list_capture_flows` / `get_capture_flow_detail` / `clear_capture_flows` / `replay_capture_flow` / `export_capture_curl` | **Phase 1 已上线** | 严禁静默安装 Root CA；`locals.json` 中 **`aiRedactCaptureSecrets` 默认开启**（自动掩码 `Authorization`/`Cookie`/`Set-Cookie`/`API Key`，且仅允许用户在设置页手动开关，AI 不可篡改）；历史环同时兜底脱敏 |
| **接口调试（3 项）** | `list_api_collections` / `save_api_request` / `run_api_request` | **Phase 2 已上线** | 仅在显式调用时发包，记录至 `CaptureStore`（可选）与 API 历史，支持 `quickjs-jit` 前后置脚本提取变量及断言结果 |

### 6.2 AI 新工作流示例

> 用户对 AI 说：*“帮我查一下刚刚 `myapp.exe` 报错 500 的那个接口，看看是不是我请求体少传了字段，然后顺便把它的网关加 300ms 延迟测一下我代码有没有超时提示。”*

AI 通过 MioWire Local API 可一次性串联完成：
1. 调用 `list_capture_flows`（`process: "myapp.exe", only_errors: true`）定位报错记录；
2. 调用 `get_capture_flow_detail` 读取详情分析 Request/Response Body（敏感凭证自动脱敏）；
3. 调用 `replay_capture_flow`（或 Phase 2 `run_api_request`）补全字段验证通过；
4. 调用 `create_rule` 创建针对该进程或目标 IP 的 `300ms` 延迟规则并启用。

---

## 7. 分阶段实施路线图、验收标准与风险控制

### 7.1 四阶段里程碑

| 阶段 | 目标与交付物 | 核心验收标准 |
| :--- | :--- | :--- |
| **Phase 0：更名与基建重构**<br>（建议 1~2 天） | • GitHub 与仓库原地更名为 `MioWire`（版本 `v0.1.0`）<br>• Crates 重命名 + 拆分空壳 `crates/miowire-proxy`<br>• 旧 `MioPipe` 数据自动单向迁移 + 新图标/双语词条<br>• 新版 Inno Setup (`MioWire.iss`) 与 CI Release 流程适配 | • 原有所有 Rust 单测与 `nsh check` 100% 通过<br>• 旧 MioPipe 管道/规则/AI 配置无损迁移至 MioWire |
| **Phase 1：抓包核心上线**（**已完成**） | • HTTP/1.1 + H2 + HTTPS MITM（`hyper` + `tokio-rustls` + `rcgen`）<br>• Root CA 生成/检测/一键安装卸载 + Bypass 名单<br>• WebSocket 帧捕获 & SSE 实时事件流<br>• 二级上游代理（HTTP/HTTPS/SOCKS5 + 常见端口探测）<br>• QUIC 一期智能降级（删 `Alt-Svc` + 可选 WinDivert 禁 UDP 443）<br>• 系统代理备份与异常自恢复 + `GetExtendedTcpTable` PID 反查<br>• Reqable 风格「网络抓包」工作台 + 右侧悬浮检查器抽屉 + HAR 导入导出<br>• **AI Local API + Skill 抓包联动（7 项能力 + 默认凭证脱敏）** | • 能稳定抓取 Chrome/Edge/Electron/Node 的 HTTPS、H2、WSS、SSE 与降级后的 H2 流量<br>• 串联 Clash/Mihomo 二级代理无环路正常上网<br>• AI 可检索抓包、查看脱敏详情、修改重发并联动注入弱网 |
| **Phase 2：接口工作台、改包与统一脚本引擎**（**已全面补全**） | • 「接口调试」工作台：Collections 无限子目录拖拽树、多标签右键菜单、环境变量与矩阵、Cookie 管理器、Params/Headers/Auth/Body/断言/脚本/文档/耗时、交互式 WS/SSE（含 AI LLM 流解析）控制台<br>• 导入 cURL / OpenAPI 3.x / Postman Collection v2.1；导出 cURL / fetch / Python / Rust<br>• 跨模块双向联动：抓包 `发送到接口调试` / `存到接口集合`、`同步到抓包流`、一键对目标域名施加弱网<br>• **统一 `quickjs-jit (=0.14.2)` 异步沙箱脚本系统**：`async/await` + `ctx.fetch` / `pm.sendRequest` + `ctx.sleep`；完整 `ctx.crypto`（SHA1/256/512、HMAC-MD5/SHA1/256/384/512、AES-128/192/256-CBC & AES-GCM、RSA-SHA256、JWT HS256/384/512/RS256）；19 项 `ctx.mock.*` 与 `{{$...}}`/`{{fn(...)}}` 动态生成器；目录级公共脚本多层继承；**抓包模式实时 `onRequest` / `onResponse` / `ctx.respond` Mock 重写**<br>• **IDE 级 `ApiCodeEditor`（原生 GPUI 虚拟化 `<Editor>`）**：`ctx.`/`pm.`/`{{变量}}` 上下文智能补全、QuickJS 编译级语法错误诊断波浪线 + JSON 模板语法诊断、`{{变量}}` 语义高亮与悬停真实值/文档预览、聚焦内联查找替换栏 (`Ctrl+F`/`Ctrl+H`)、桌面右键菜单与 JSON/JS 一键格式化<br>• **AI Local API 接口调试能力（`list_api_collections` / `save_api_request` / `run_api_request`，共 32 项）** | • OpenAPI / Postman / cURL 秒级导入并生成集合树<br>• 异步子请求鉴权、`AES`/`RSA`/`JWT` 签名、目录公共脚本继承与抓包实时 Rewrite/Mock 全部跑通并通过测试<br>• IDE 编辑器实现 0 卡顿实时补全、语法诊断与变量悬停预览 |

### 7.2 编辑器与脚本弹窗动效清单（Motion Inventory）

- `ApiCodeEditor` 悬停预览卡片 / 诊断跳转：由原生 `onHover` + `editorRef.rangeBounds` 定位浮层，点击状态栏错误摘要调用 `editorRef.goToLine` 平滑定位光标。
- `ApiCodeEditor` 查找/替换栏：`Ctrl+F` / `Ctrl+H`（聚焦作用域 `keymap.bind(..., { overFocused: true })`）展开与收起，复用 GPUI `<Editor search>` 原生高亮跳转。
- `ApiFolderScriptDialog` & `CaptureScriptsDialog`：复用标准 `<UiDialog>` 弹簧缩放进出场动效与 `<AppleSegmented>` 滑块过渡（遵循 `reduceMotion`）。
| **Phase 3：全能进阶能力** | • WinDivert 按应用透明抓包（无需程序配置系统代理）<br>• 原生 QUIC / HTTP/3 MITM（`quinn` + `h3`）<br>• 交互式请求/响应断点（Breakpoint） | • 游戏、CLI 或忽略系统代理的程序可勾选进程直接解出 HTTPS/H3 流量 |

### 7.2 性能与安全红线

1. **吞吐与内存红线**：
   - 未开启抓包代理时，代理线程完全不启动，`0` 监听端口、`0` 内存开销、`0` 延迟损耗。
   - 开启抓包代理传输 1GB 大文件下载时，采用流式转发与单包上限截断（默认 >10MB 响应不进内存解码、仅透传或按需落盘），进程常驻内存增幅不超过 `150 MB`。
2. **证书与隐私安全**：
   - 严禁跨机器复用 Root CA 私钥；CA 私钥文件权限严格限制为当前 Windows 用户 ACL 只读。
   - AI Local API 读取抓包详情时默认对认证凭证头进行脱敏掩码。
3. **系统代理不留后遗症**：
   - 任何涉及系统代理修改的代码路径必须配合 RAII Drop / Panic Hook / Watchdog 与启动前脏状态恢复检查，确保极端断电重启后也能一键自愈恢复网络。
