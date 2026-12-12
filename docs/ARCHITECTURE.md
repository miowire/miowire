# MioPipe 技术架构设计 (`ARCHITECTURE.md`)

> 版本：v0.2（定稿评审版）  
> 核心技术栈：NSH 0.9.0 Mixed Mode (`TSX` + `ext/miopipe-native`) + `miopipe-daemon` (Rust + WinDivert 2.2 + ETW)  
> 架构参考：`D:\program\rust\mio-proxy` 的双进程提权与 `mio-helper` 本地鉴权模式。

---

## 1. 总体双进程特权分离架构

为了兼顾 Windows 桌面体验（GUI 不受管理员 UIPI 拖拽隔离影响、日常运行无需每次弹 UAC）与 WinDivert 内核驱动所需的管理员权限，MioPipe 采用与 `mio-proxy` 一致的 **“非提权 GUI + 提权 Daemon”** 架构：

```text
+---------------------------------------------------------------+
|  MioPipe.exe (NSH 0.9.0 非提权桌面进程)                        |
|  ├── TSX UI Layer (src/pages/*, src/ui/*, src/store/*)        |
|  └── ext/miopipe-native (nshm Rust 桥接模块)                  |
|        ├── 读取系统图标 / 文件选择 / 配置持久化                |
|        └── 本地 HTTP+JSON IPC 客户端 (127.0.0.1 + Bearer Token)|
+------------------------------+--------------------------------+
                               |  Loopback HTTP/JSON
                               |  (X-MioPipe-Token 鉴权)
                               v
+---------------------------------------------------------------+
|  miopipe-daemon.exe (提权后台引擎进程)                         |
|  ├── 启动方式 1: Windows 计划任务 (Highest Privileges, 免 UAC)  |
|  ├── 启动方式 2: ShellExecuteW("runas") 一次性 UAC 提权回退    |
|  ├── Parent PID Watchdog (父进程退出/崩溃即自动清理退场)       |
|  └── 5 线程核心数据面与控制面 (WinDivert 2.2 + ETW + DSL)      |
+------------------------------+--------------------------------+
                               |
                               v
             WinDivert64.sys (官方已签名 WFP 驱动)
```

### 1.1 提权与生命周期安全
1. **一次性免 UAC 计划任务（参考 `mio-os/src/helper.rs`）**：
   - 用户一键注册绑定当前用户 SID 的 Windows Scheduled Task（`RunLevel: HighestAvailable`），此后每次打开 MioPipe 由 GUI 静默唤醒 `miopipe-daemon.exe`，零 UAC 弹窗。未注册时支持 `ShellExecuteW("runas")` 临时提权回退。
2. **动态端口与一次性通信令牌**：
   - GUI 分配空闲 `127.0.0.1` 端口与随机 256-bit `token`（写入受当前用户 ACL 保护的临时请求文件，Daemon 读取后立即删除），所有控制请求必须校验 `X-MioPipe-Token`。
3. **Parent PID 看门狗**：
   - Daemon 每 `500ms` 监测 GUI 进程存活状态。一旦 GUI 崩溃或被强杀，Daemon 立即关闭 WinDivert 句柄，瞬间恢复系统全部网络直连。

---

## 2. Fail-Safe 自保护与全局豁免机制

1. **强制保护（不可关闭）**：
   - WinDivert `NETWORK` 层过滤表达式默认附加 `!loopback`，保证 `127.0.0.1` / `::1` 与 GUI-Daemon 通信绝对畅通；
   - 数据面二次豁免 `miopipe-daemon.exe` 自身 PID。
2. **一键安全豁免（可在概览页开关）**：
   - **豁免局域网（`bypass_lan`）**：匹配 `10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`fc00::/7`、`fe80::/10`，避免给某应用加高延迟/丢包时把本地代理端口或 NAS 访问拖垮。
   - **豁免 DNS（`bypass_dns`）**：放行目的/源端口为 `53` 的包，避免域名解析超时引发全应用假死（同时不影响被动 DNS 嗅探）。
3. **Panic Hook & 信号处理**：
   - 发生 panic 或收到 `CTRL_C` / `CTRL_CLOSE` / `CTRL_SHUTDOWN` 时，第一时间 `WinDivertShutdown` + `WinDivertClose`。
4. **全局队列内存安全阀 + 临时倒计时**：
   - 全局延迟队列总缓存默认上限 `64 MB`，超限立即 Tail Drop；
   - 支持规则级与全局级 **`expires_at` 临时倒计时**（由控制线程定时检查到期并原子触发暂停/关闭，无需前端常驻）。

---

## 3. WinDivert 2.2 五线程数据面设计

```text
  [ETW Kernel-Process] ──> Thread 1: etw-proc-thread ──> ProcessTreeTable
                                                               │
  [WinDivert FLOW]     ──> Thread 2: flow-track-thread ──> FlowTable (5-tuple -> PID, Stats)
                                                               │
  [WinDivert NETWORK]  ──> Thread 3: packet-rx-thread ─────────┴──> 1. 旁路 DNS 嗅探 -> DomainIpCache
                              │                                     2. 匹配 ArcSwap<CompiledPolicy>
                              ├─ 豁免 / 未命中 ──> 立即 WinDivertSend (零延迟旁路)
                              ├─ 命中拦截     ──> Drop + 计数
                              └─ 命中整形     ──> 丢包(均匀/突发) ─> 令牌桶 ─> 延迟小顶堆
                                                                                  │
  [WaitableTimerExW]   <── Thread 4: packet-tx-thread <───────────────────────────┘
                              │
                              └─ 到点唤醒 ──> WinDivertSend 注入回协议栈

  [GUI HTTP/JSON]      <── Thread 5: control-api-thread (DSL 编译发布、快照、命中链诊断、倒计时巡检)
```

### 3.1 `etw-proc-thread`（进程树与子进程继承）
- 启动时全量扫描（`CreateToolhelp32Snapshot` + `QueryFullProcessImageNameW`），随后通过 ETW `Microsoft-Windows-Kernel-Process` 实时增量维护 `PID -> ProcessNode { pid, ppid, exe_path_lower, ancestors }`。
- 进程退出后保留 `10 秒` TTL 宽限期，解决短命子进程最后一个包晚到导致的归属丢失问题；预缓存 `ancestors` 路径以支持 `O(depth)` 子进程树匹配。

### 3.2 `flow-track-thread`（WinDivert `FLOW` 五元组映射）
- 监听 `WINDIVERT_LAYER_FLOW`（`WINDIVERT_FLAG_SNIFF | WINDIVERT_FLAG_RECV_ONLY`）的 `ESTABLISHED` / `DELETED` 事件获取精确 `5-tuple -> PID`。
- 首包或存量连接未命中时，通过节流的 `GetExtendedTcpTable` / `GetExtendedUdpTable` 快照兜底补齐。

### 3.3 `packet-rx-thread`（高速收包、被动 DNS 嗅探与策略评估）
- 句柄：`WinDivertOpen("!loopback and (ip or ipv6)", WINDIVERT_LAYER_NETWORK, 100, 0)`。
- **被动 DNS 嗅探（不劫持 DNS）**：检测到入站 `src.port == 53` 的 UDP 包时，轻量解析 DNS Answer 中的 A / AAAA 记录，将 `IP -> (domain, expires_at_ttl)` 写入并发字典 `DomainIpCache`，供表达式中的 `dst.domain` 使用。
- **零分配头解析 + 无锁策略快照**：读取 IPv4/IPv6、协议、端口、TCP Flags、包长，通过 `arc_swap::ArcSwap<CompiledPolicy>` 零锁匹配。

### 3.4 `packet-tx-thread`（高精度微秒级调度）
- 使用 `QueryPerformanceCounter` (QPC) + `BinaryHeap<Reverse<ScheduledPacket>>` + Windows 高精度等待定时器 `CreateWaitableTimerExW(..., CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, ...)`，实现 `~0.5ms–1ms` 级别延迟与抖动精度。

### 3.5 `control-api-thread`（本地控制面）
- `GET /health`：驱动健康状态、权限模式、运行时长。
- `POST /expr/validate`：即时解析校验类 Wireshark 表达式，返回 AST 摘要或精确行列报错。
- `PUT /policy`：接收最新预设、应用、分组与规则配置，编译为 `CompiledPolicy`（含 CIDR Trie、预设索引与已编译 `ExprAst`）并原子热切换（尽量复用既有令牌桶余额，防止改配置时速率突刺）。
- `POST /bypass`：全局一键暂停/直通（`Ctrl+Shift+P`）。
- `GET /snapshot`：聚合返回速率序列、连接快照（含每个连接的 `RuleTrace` 命中链摘要）、运行中进程树与规则统计。
- `POST /diagnose`：按输入 `(app_path, dst_ip, dst_port, proto, direction)` 离线模拟并输出完整 `RuleTrace` 命中链。

---

## 4. 统一数据模型、表达式 DSL 与冲突计算规则

### 4.1 管道与预设模型

```rust
pub struct BurstLossSpec {
    pub enabled: bool,
    pub enter_burst_bps: u16,         // 正常态进入突发丢包态概率 (万分比)
    pub stay_burst_bps: u16,          // 停留在突发丢包态概率 (控制连续丢包长度)
    pub burst_loss_bps: u16,          // 突发态内的丢包率 (通常 5000..=10000)
    pub periodic_stall_every_ms: u32, // 可选：周期性断流间隔 (0 表示关闭)
    pub periodic_stall_dur_ms: u32,   // 每次断流持续时长 (ms)
}

pub struct PipeSpec {
    pub action: PipeAction,           // Allow | Block
    pub bandwidth_bps: Option<u64>,   // None 表示不限速
    pub buffer_bytes: u32,            // 默认 150_000 (150 KB)
    pub latency_ms: u32,              // 固定延迟 (ms)
    pub jitter_ms: u32,               // 抖动 (±ms)
    pub loss_rate_bps: u16,           // 均匀丢包率万分比 (0..=10000)
    pub burst_loss: BurstLossSpec,    // 突发丢包 / 周期卡顿 (默认关闭)
    pub out_of_order_bps: u16,        // 乱序率万分比
    pub duplicate_bps: u16,           // 重复包率万分比
}

pub struct DirectionalPipe {
    /// 上下行同步锁开关，默认 `false`（下载 Inbound 与上传 Outbound 默认独立配置）
    /// 无论同步与否，底层始终为 `outbound`（上传）和 `inbound`（下载）维护完全独立的令牌桶、延迟队列与丢包器。
    pub sync_directions: bool,
    pub outbound: PipeSpec,           // 上传 (Outbound)
    pub inbound: PipeSpec,            // 下载 (Inbound)
}

/// 一等公民「管道预设」：可被 App / Group / FilterRule 共用
pub struct PipePreset {
    pub id: String,
    pub name: String,
    pub builtin: bool,
    pub pipe: DirectionalPipe,
}

pub enum PipeBinding {
    FollowGroup,                      // 仅 App 可用：继承所属分组预设
    PresetRef { preset_id: String },  // 引用预设库（随预设改动实时联动）
    Custom(DirectionalPipe),          // 独立自定义参数
}
```

### 4.2 统一应用、分组与表达式规则模型

```rust
pub struct AppRule {
    pub id: String,
    pub enabled: bool,
    pub expires_at_unix: Option<u64>, // 临时倒计时自动关闭
    pub matcher: AppMatcher,          // ExactPath | WildcardPath
    pub include_children: bool,
    pub child_bucket_mode: BucketMode,// SharedWithParent (默认) | PerProcess
    pub group_ids: Vec<String>,
    pub binding: PipeBinding,         // 默认 FollowGroup；若设 PresetRef/Custom 则优先级 > 分组
}

pub struct GroupRule {
    pub id: String,
    pub name: String,
    pub color_role: String,
    pub enabled: bool,
    pub expires_at_unix: Option<u64>,
    pub bandwidth_mode: GroupBandwidthMode, // PerMember (各自套用模板) | SharedBucket (共享总带宽上限)
    pub member_app_ids: Vec<String>,
    pub binding: PipeBinding,         // PresetRef | Custom
}

/// 统一高级规则（合并目标 IP / 域名 / 端口 / 协议 / 类 Wireshark 表达式）
pub struct FilterRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub priority: i32,
    pub expires_at_unix: Option<u64>,
    pub matcher: RuleMatcher,
    pub conflict_mode: ConflictMode,  // Override (覆盖下方，默认) | Stack (与下方叠加)
    pub binding: PipeBinding,         // PresetRef | Custom
}

pub enum RuleMatcher {
    /// 由可视化构建器或用户手写生成，均编译为同一个 AST 执行
    Expression {
        source: String,               // 例: `app == "chrome.exe" && dst.ip in 104.16.0.0/12`
        visual_draft: Option<VisualFilterDraft>,
    },
    /// V2 预留：脚本规则扩展槽位（如 Rhai / Lua）
    #[allow(dead_code)]
    Script { engine: String, code: String },
}
```

### 4.3 类 Wireshark 表达式 DSL 语法与编译优化
- **运算符**：`&&`、`||`、`!`、`(...)`、`==`、`!=`、`in`（IP 属 CIDR / 值属集合）、`~`（通配符或域名匹配）、`>` / `>=` / `<` / `<=`、`a..b`（端口/数值范围）。
- **支持的字段**：
  - 进程与分组：`app`（进程名或路径）、`proc.tree`（进程及祖先任意命中）、`group`（所属分组名）
  - 网络地址与域名：`src.ip`、`dst.ip`、`dst.domain`（被动 DNS 嗅探表查得）、`src.port`、`dst.port`、`proto`（`tcp`/`udp`/`icmp`）
  - 方向与包特征：`outbound`、`inbound`、`pkt.len`、`tcp.flags.syn` / `ack` / `rst` / `fin`
- **零分配快速求值**：
  - 编译期将 CIDR 列表编译为 `IpNet` 前缀树/位掩码，字符串小写规范化，端口区间转为整数范围比较；
  - 求值过程在栈上完成，支持布尔短路（先算轻量字段 `proto`/`port`/`ip`，再按需查 `dst.domain`/`proc.tree`）。

### 4.4 规则优先级、叠加判定与命中链诊断 (`RuleTrace`)

当方向为 $d \in \{\text{Out}, \text{In}\}$ 的包到达时，按以下严格顺序裁决（并记录每一步到流级 `RuleTrace` 供诊断器展示）：

1. **全局安全阀检查**：命中强豁免（Loopback / Daemon PID）或已勾选的 `bypass_lan` / `bypass_dns` → 直接放行。
2. **第一层：表达式规则（`Rules`，按优先级从高到低匹配首条命中 $R$）**：
   - 若命中 $R$ 且 `R.conflict_mode == Override`：生效管线集合 $\mathcal{P} = \{ R \}$，**停止向下查找**。
   - 若命中 $R$ 且 `R.conflict_mode == Stack`：将 $R$ 加入 $\mathcal{P}$，继续向下查找应用与分组。
3. **第二层：应用与分组（`App > Group` 覆盖法则）**：
   - 找到进程（或通过 `include_children` 追溯祖先）匹配的启用 `AppRule` $A$，以及其所属的启用 `GroupRule` 集合 $\{G_k\}$。
   - **关键优先级规则**：
     - 若存在 $A$ 且 `A.binding != FollowGroup`：**单应用自身配置覆盖分组的弱网/限速配置**（将 $A$ 放入 $\mathcal{P}$，标记 $\{G_k\}$ 为 `OverriddenByApp`）。
     - 若仅 $A$ 为 `FollowGroup` 或未建独立 $A$ 规则而属于 $\{G_k\}$：将 $\{G_k\}$ 放入 $\mathcal{P}$（继承分组预设）。
     - **分组共享总带宽总闸门**：无论组内成员 $A$ 是否单独覆盖了自己的参数，只要所属分组 $G$ 开启了 `SharedBucket`（共享总带宽上限），$G$ 的**总带宽令牌桶依然作为外层总限速器串联生效**（不会因为单应用覆写了更小或更大的速率而绕过全组总上限）。
4. **合成管线执行**：
   - **拦截判定**：$\mathcal{P}$ 中任一规则在该方向为 `Block` → 直接丢弃。
   - **丢包判定**：联合均匀丢包 $P_{\text{loss}} = 1 - \prod_{r \in \mathcal{P}} (1 - p_r)$；对开启了 `burst_loss` 的规则，按每条规则独立的 Gilbert-Elliott 两态状态机（Good ↔ Bad）与周期断流时钟联合判定。
   - **分级限速**：串联扣除 $\mathcal{P}$ 中全部有效令牌桶（外加开启 `SharedBucket` 的分组总桶），取最晚放行时间 $t_{\text{rate}}$；任一桶队列字节超过 `buffer_bytes` 时执行尾丢弃。
   - **延迟与抖动**：$L_{\text{base}} = \min(\sum_{r \in \mathcal{P}} \text{latency\_ms}_r, 10000)$，$\Delta L \sim \text{Uniform}(-\sum J_r, +\sum J_r)$，$t_{\text{release}} = t_{\text{rate}} + \max(0, L_{\text{base}} + \Delta L)$（非乱序包保证同流单调保序）。

---

## 5. 仓库目录结构与 Rust / TSX 职责边界

```text
D:\program\rust\miopipe\
├── nsh.json                     # NSH 0.9.0 清单、capabilities 与 Light/Dark Theme Tokens
├── tsconfig.json
├── DESIGN.md                    # UI 与交互设计规范 (v0.2)
├── docs/
│   ├── ARCHITECTURE.md          # 本文档 (v0.2)
│   └── PLAN.md                  # 分阶段实施计划 (v0.2)
├── assets/
│   ├── icon.png / tray.png
│   └── icons/*.svg              # Lucide SVG 图标族
├── src/
│   ├── ui/                      # App 自有风格组件库 (封装 nsh/base)
│   ├── components/              # AppShell, PipelineEditor, ExprBuilder, RuleTraceDrawer
│   ├── pages/                   # Overview, Pipes, Apps, Rules, Connections, Settings
│   ├── store/                   # TSX 交互与配置 Store (含 Pipes / Apps / Rules 持久化)
│   └── types/
├── crates/
│   ├── miopipe-protocol/        # 共享模型、PipePreset、ExprParser/ExprAst、RuleTrace、单元测试
│   ├── miopipe-os/              # Windows 提权、Scheduled Task Helper、进程图标提取
│   └── miopipe-daemon/          # 提权后台引擎 (WinDivert 2.2 + ETW + DNS Snooping + 整形管线)
└── ext/
    └── miopipe-native/          # NSH #[native_module("miopipe-native")] 桥接 crate
```

- **Single Owner per State**：
  - `miopipe-daemon` (Rust)：拥有实时连接表、速率历史、进程树、DNS 嗅探缓存、规则命中链 `RuleTrace` 及倒计时运行态，由 `ext/miopipe-native` 定时同步快照给 TSX 只读视图。
  - `TSX Store`：拥有预设库、应用/分组/规则配置持久化与 UI 交互状态；编辑并校验后下发完整配置快照给 Rust 原子编译生效。
