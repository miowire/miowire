# MioPipe 实施计划与里程碑 (`PLAN.md`)

> 版本：v0.2（定稿评审版）  
> 当前状态：**M0 已完成**，待最终确认后直接启动 **M1（NSH 0.9.0 UI 原型）**。

---

## 1. 分阶段里程碑 (M0 ~ M6)

### M0：项目脚手架与设计/架构定稿（当前阶段）
- **交付物**：
  - `D:\program\rust\miopipe`（NSH 0.9.0 `--template mixed` 基线与 Git 仓库）
  - [`DESIGN.md`](../DESIGN.md)（v0.2：6+1 视图、双通道独立限速、App > Group、预设库、可视化 ↔ 表达式双模、命中链诊断、倒计时、Motion Inventory）
  - [`docs/ARCHITECTURE.md`](./ARCHITECTURE.md)（v0.2：双进程提权、WinDivert 5 线程数据面、被动 DNS 嗅探、DSL 编译与 AST 求值、Gilbert-Elliott 突发丢包）
  - [`docs/PLAN.md`](./PLAN.md)（本实施计划）

---

### M1：NSH 0.9.0 设计系统、`src/ui/` 组件库与高保真交互原型
- **目标**：先做出**可真机运行、界面完整、可用 Mock 数据完整体验全部交互**的桌面应用原型，验证手感、视觉密度、浅色/深色主题与动效，再接真驱动。
- **主要交付**：
  - 配置 `nsh.json`（Light/Dark 完整 `"theme"` 语义 Tokens、Windows `capabilities`、隐藏式标题栏窗口与图标配置）。
  - 准备 Lucide SVG 图标集与 `src/ui/` 基础层（`Icon`, `Button`, `IconButton`, `Input`, `NumberInput`, `CodeEditor`, `Slider`, `Switch`, `Checkbox`, `Select`, `Segmented`, `Tabs`, `Menu`, `ContextMenu`, `Popover`, `Tooltip`, `Dialog`, `AlertDialog`, `Sheet`, `Toast`, `DataTable`, `TrafficPlot`, `Badge`, `Card`, `Empty` + `motion.ts`）。
  - 构建 `UiGallery` 调试页（检验全组件 Light/Dark 全状态）。
  - 构建 `AppShell` 与 **5+1 核心视图**（`Overview`, `Pipes`, `Apps`, `Rules`, `Connections`, `Settings`）及共用复合组件：
    - `PipelineEditor`（方案 A：支持直接绑定「管道/预设组」或切换为「行内自定义」+ 一键「存为新管道组」；默认并排独立 `↓ 下载 / ↑ 上传` 限速滑块 + 同步锁、分方向延迟/抖动/丢包、高级折叠区含突发丢包/周期卡顿/Buffer/乱序/重包）
    - `ExprBuilder`（`Rules` 页的可视化条件构建器 ↔ 类 Wireshark 表达式双模切换与语法提示）
    - `RuleTraceDrawer`（`Connections` 页点击任意连接弹出 DevTools 风格命中链诊断器）
    - 临时倒计时菜单（5m / 15m / 1h）与 `Overview` 全局 LAN / DNS 豁免开关。
  - 编写 UI 交互测试 `App.test.tsx`。
- **验证命令**：
  ```pwsh
  nsh check
  nsh build
  nsh test
  nsh run   # Light / Dark / 860x560 最小窗口实机体验全部交互
  ```

---

### M2：Rust 多 Crate 工作区、WinDivert 2.2 驱动集成与免 UAC 提权
- **目标**：打通“非提权 GUI ↔ 提权 Daemon ↔ WinDivert 2.2 官方签名驱动”完整生命周期。
- **主要交付**：
  - `crates/miopipe-protocol`：共享模型（`PipePreset`, `PipeBinding`, `AppRule`, `GroupRule`, `FilterRule`, `RuleMatcher`, `RuleTrace`, `DaemonSnapshot`）、类 Wireshark 表达式词法/语法解析器 (`ExprParser` + `ExprAst`) 及完备单元测试。
  - `crates/miopipe-os`：Windows 权限检测、Scheduled Task Helper 一键注册/卸载、UAC 回退、进程/EXE 图标提取。
  - `crates/miopipe-daemon`：`parent_pid` 看门狗、Token 鉴权本地控制面、WinDivert 2.2 `!loopback` 旁路自检、Panic/信号安全释放句柄保护。
  - `ext/miopipe-native`：导出 `#[module]` 桥接接口并生成 `.nsh/types`。
- **验证命令**：
  ```pwsh
  cargo test --workspace
  nsh check
  ```

---

### M3：ETW 进程树 + WinDivert `FLOW` + 被动 DNS 嗅探 + 实时连接监控
- **目标**：真实观测本机进程树、网络连接、解析域名与实时速率，并在 UI 中呈现真实流与命中预览。
- **主要交付**：
  - `etw-proc-thread`：全量进程快照 + ETW `Microsoft-Windows-Kernel-Process` 增量父子追踪 + 10s 退出宽限期 + 祖先路径缓存。
  - `flow-track-thread`：`WINDIVERT_LAYER_FLOW` 事件监听 + `GetExtendedTcpTable/UdpTable` 首包兜底。
  - 被动 DNS 嗅探模块（`DomainIpCache`，旁路记录 DNS Answer 的 IP → Domain 与 TTL）。
  - 联通 `Overview` 真实曲线、`Apps` 真实进程树与 `Connections` 实时连接表（支持 `dst.domain` 展示）。
- **验证命令**：
  ```pwsh
  cargo test -p miopipe-daemon
  # 实测：终端内启动子进程访问域名，验证连接表准确呈现父子进程树与嗅探域名
  ```

---

### M4：统一表达式求值、分层限速与高精度弱网整形管线
- **目标**：实现核心数据面：**拦截 / 上下行独立限速 / 高精度延迟与抖动 / 均匀与突发丢包 / 乱序 / 重复包 / 倒计时到期**。
- **主要交付**：
  - `ExprAst` 零分配快速求值器（支持 `app`, `proc.tree`, `group`, `dst.ip`, `src.ip`, `dst.domain`, `dst.port`, `src.port`, `proto`, `outbound`, `inbound`, `pkt.len`, `tcp.flags.*`）。
  - 严格裁决引擎：安全豁免（Loopback + 可选 LAN / DNS）→ `Rules`（`Override` / `Stack`）→ `App > Group` 覆盖法则（保留 `Group SharedBucket` 外层总闸门），并生成 `RuleTrace`。
  - 上下行完全独立的分级令牌桶、Gilbert-Elliott 突发丢包 & 周期断流状态机、Windows 高精度定时器 `CreateWaitableTimerExW` (`CREATE_WAITABLE_TIMER_HIGH_RESOLUTION`) + QPC 延迟小顶堆、全局 `64 MB` 缓冲安全阀与 `expires_at` 巡检。
- **完整单元测试（`cargo test`）**：
  - 表达式解析报错（行/列定位）、AST 求值（IP/CIDR、域名通配、端口范围、布尔短路）。
  - `Rules > App > Group` 优先级及 `Group SharedBucket` 外层总上限约束测试。
  - Gilbert-Elliott 突发丢包收敛、联合丢包概率、上下行独立令牌桶速率精度与尾丢弃测试。

---

### M5：前后端全链路联调、闭环操作与实网精度压测
- **目标**：打通所有闭环流程并在真实网络下压测精度与可靠性。
- **主要交付**：
  - `Connections` 右键 `ContextMenu` 一键建应用管道、预填表达式规则（IP/CIDR/域名）、级联子菜单加入分组、立即拦截。
  - 命中链诊断器实时联调 + 预设修改热联动 + 倒计时自动暂停通知 + 系统托盘与 `keymap` 快捷键 + JSON 导入/导出。
- **实网压测验收标准**：
  - **延迟精度**：对目标 IP 分别设定 `↑ 0ms / ↓ 100ms` 或双向 `100ms`，`ping` RTT 增量误差稳定在 `±2ms` 内。
  - **双向独立限速**：同时设置 `↓ 2 MB/s` 与 `↑ 500 KB/s` 进行上传+下载压测，两边平均速率误差 `< 5%`。
  - **App > Group 优先级**：组内设 `↓ 5 MB/s`、单应用设 `↓ 1 MB/s`，验证单应用严格走 `1 MB/s`，同组未覆写应用走 `5 MB/s`；开启分组共享总上限时总和不超过上限。
  - **表达式与域名规则**：验证 `app == "curl.exe" && dst.domain ~ "*.example.com"` 能精准命中并整形。
  - **突发丢包与防断网**：验证突发丢包可产生连续丢包序列；强杀 GUI 后 Daemon 在 1 秒内清理 WinDivert 句柄恢复网络。

---

### M6：NSH 规范验收、双主题视觉检查与打包发布
- **验证与交付清单**：
  1. `cargo test --workspace` 全通过。
  2. `nsh check`、`nsh build` 零警告零错误。
  3. `nsh test` 覆盖全页面交互、`Select` / `Menu` / `ContextMenu` / `Sheet` / `Dialog` / `Tabs` 与表达式编辑流。
  4. **Finishing Checklist（Light & Dark 双主题实机截图审查）**：圆角、字体与 `tabular-nums`、对齐脊线、语义对比度、全部交互态。
  5. **Motion Inventory 逐条实机核验**（含 `reduceMotion` 降级）。
  6. 打包携带官方已签名 `WinDivert.dll` + `WinDivert64.sys` 的独立发行包。

---

## 2. V2 后续迭代规划（当前版本预留接口，不阻塞首版上线）

1. **脚本规则引擎（`RuleMatcher::Script`）**：在已有 `RuleMatcher` 枚举中预留扩展位，后续可接入轻量嵌入式脚本（如 Rhai / Lua）实现自定义按包逻辑或有状态流控。
2. **场景模式（Scenarios）**：将整套启用的应用/分组/规则打包成场景（如 `日常办公` / `弱网联调` / `游戏护航`），托盘一键切换。
3. **迷你置顶悬浮条**：弱网调试时缩为小巧置顶浮窗，实时拖动当前关注管道的延迟/丢包/限速滑块。

---

## 3. 关键技术风险与对策

| 风险项 | 影响 | 应对策略 |
| :--- | :--- | :--- |
| **强内核反作弊软件冲突** | 如 Riot Vanguard / EAC / ACE 运行时可能禁止 WinDivert 加载 | 设置页提供清晰驱动诊断指引；默认按需开启，不玩反作弊游戏或调试时随时启停 |
| **高延迟+大流量内存暴涨** | 长时间缓存大流量包体可能耗尽内存 | 每桶默认 `150 KB` 缓冲上限 + 全局 `64 MB` 硬安全阀，超限立即 Tail Drop 并上报计数 |
| **WinDivert 驱动签名失效** | 自行重编 `.sys` 在开启 Secure Boot 的 Win10/11 上无法加载 | **严格直接分发官方原版已签名二进制（`WinDivert 2.2`）**，启动前校验文件完整性 |
| **首包 PID 竞态** | `NETWORK` 层首包早于 `FLOW` 事件到达 | `FlowTable` 未命中时触发节流 `GetExtendedTcpTable/UdpTable` 兜底查询 |
| **DNS 嗅探缓存滞后** | 已缓存的老域名连接在开启 MioPipe 前已完成解析 | 启动时保留基于 IP/CIDR 的直接匹配；开启后新发起或续期解析的 DNS 响应即时入表 |
| **Windows 定时器精度不足** | 普通 `sleep` 有 15.6ms 粒度的阶梯误差 | 显式使用 `CreateWaitableTimerExW` + `CREATE_WAITABLE_TIMER_HIGH_RESOLUTION` 配合 QPC |
