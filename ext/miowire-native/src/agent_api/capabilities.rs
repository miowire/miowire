use serde_json::{Value, json};

pub(super) struct CapDef {
    pub(super) name: &'static str,
    pub(super) category: &'static str,
    pub(super) summary: &'static str,
    pub(super) mutating: bool,
    pub(super) dangerous: bool,
    pub(super) tags: &'static [&'static str],
    pub(super) keywords: &'static str,
    pub(super) include_dsl: bool,
    pub(super) parameters: fn() -> Value,
    pub(super) examples: fn() -> Value,
}

fn pipe_params(is_create: bool) -> Value {
    let mut m = serde_json::Map::new();
    if !is_create {
        m.insert("pipe_id".into(), json!("string (与 pipe_name 二选一)"));
        m.insert("pipe_name".into(), json!("string (与 pipe_id 二选一)"));
        m.insert("name".into(), json!("string (新名称，可选)"));
    } else {
        m.insert("name".into(), json!("string (必填，管道名称)"));
    }
    m.insert("description".into(), json!("string (可选，用途说明)"));
    m.insert("bandwidth_mode".into(), json!("perMember | shared"));
    m.insert("color_role".into(), json!("primary | success | warning | destructive | chart-5"));
    m.insert("enabled".into(), json!("boolean"));
    m.insert("action".into(), json!("allow | block"));
    m.insert("block_direction".into(), json!("both | outbound | inbound"));
    m.insert("impairment_direction".into(), json!("both | inbound | outbound"));
    m.insert("down_kbps".into(), json!("number | null (null = 不限速)"));
    m.insert("down_mbps".into(), json!("number | null"));
    m.insert("up_kbps".into(), json!("number | null"));
    m.insert("up_mbps".into(), json!("number | null"));
    m.insert("latency_ms".into(), json!("number (0..10000)"));
    m.insert("jitter_ms".into(), json!("number (0..5000)"));
    m.insert("loss_pct".into(), json!("number (0..100)"));
    m.insert("out_of_order_pct".into(), json!("number (0..100)"));
    m.insert("duplicate_pct".into(), json!("number (0..100)"));
    m.insert("countdown_minutes".into(), json!("integer | null (临时控流倒计时，null 清除)"));
    Value::Object(m)
}

pub(super) fn capabilities() -> &'static [CapDef] {
    static CAPS: &[CapDef] = &[
        CapDef {
            name: "get_status",
            category: "system",
            summary: "读取全局控流引擎状态、实时系统上下行速率、管道/应用/规则统计及倒计时。",
            mutating: false,
            dangerous: false,
            tags: &["status", "engine", "telemetry"],
            keywords: "状态 概览 引擎 速率 统计 status overview engine traffic",
            include_dsl: false,
            parameters: || json!({}),
            examples: || json!([{}]),
        },
        CapDef {
            name: "set_engine_state",
            category: "system",
            summary: "启停流量引擎、切换全局紧急直通（Bypass）或设置全局临时控流倒计时。",
            mutating: true,
            dangerous: true,
            tags: &["engine", "bypass", "countdown"],
            keywords: "启动 停止 引擎 全局直通 绕过 倒计时 engine bypass start stop countdown",
            include_dsl: false,
            parameters: || json!({
                "engine_running": "boolean (可选)",
                "global_bypass": "boolean (可选)",
                "countdown_minutes": "integer | null (可选；null 清除倒计时)"
            }),
            examples: || json!([{ "global_bypass": false, "countdown_minutes": 30 }]),
        },
        CapDef {
            name: "get_preferences",
            category: "settings",
            summary: "读取外观主题、桌面材质、LAN/DNS 旁路、延迟队列上限与默认冲突策略。",
            mutating: false,
            dangerous: false,
            tags: &["settings", "preferences"],
            keywords: "偏好 设置 主题 材质 旁路 队列 preferences settings theme",
            include_dsl: false,
            parameters: || json!({}),
            examples: || json!([{}]),
        },
        CapDef {
            name: "update_preferences",
            category: "settings",
            summary: "更新 MioWire 外观、材质、托盘、悬浮球、自启动、LAN/DNS 绕过、安全阀以及三大模式 UI 布局偏好（立即同步界面与本地配置）。",
            mutating: true,
            dangerous: false,
            tags: &["settings", "preferences", "ui", "tray", "bypass"],
            keywords: "修改 设置 主题 强调色 材质 托盘 悬浮球 侧边栏 自启动 绕过 队列 分栏 偏好 preferences theme backdrop tray bypass ui",
            include_dsl: false,
            parameters: || json!({
                "language": "zh-CN | en-US",
                "appearance": "system | light | dark",
                "accentColor": "blue | graphite | purple | orange | green",
                "windowBackdrop": "auto | mica | acrylic | none",
                "updateMirror": "ghproxy | official",
                "minimizeToTray": "boolean",
                "sidebarCollapsed": "boolean",
                "windowVisible": "boolean",
                "connectionsPaused": "boolean (暂停/恢复流控连接表实时刷新)",
                "bypassLan": "boolean",
                "bypassLoopback": "boolean",
                "bypassDns": "boolean",
                "maxQueueMb": "integer (16..512)",
                "confirmDangerousRules": "boolean",
                "defaultConflictMode": "override | stack",
                "capture_ui_prefs": "object ({ splitAxis?, viewMode?, inspectorMode?, searchBody?, inspectorSize?, search?, category?, hostFilter?, processFilter? })",
                "api_ui_prefs": "object ({ sidebarSection?, splitAxis?, recordToCapture?, autoCookies?, activeRequestTab?, activeResponseTab?, sidebarSearch? })"
            }),
            examples: || json!([{ "sidebarCollapsed": true, "bypassLan": true, "api_ui_prefs": { "recordToCapture": true } }]),
        },
        CapDef {
            name: "navigate_ui",
            category: "system",
            summary: "在 MioWire 三大模式（流量控制 / 网络抓包 / 接口调试）、设置页、侧边标签、详情页、搜索框及窗口显隐间即时切换并同步 UI 状态。",
            mutating: true,
            dangerous: false,
            tags: &["ui", "navigate", "mode", "settings", "tab"],
            keywords: "切换 页面 模式 导航 设置 搜索 返回 窗口 详情 navigate ui mode tab settings capture api shaping",
            include_dsl: false,
            parameters: || json!({
                "mode": "shaping | capture | api (可选，切换顶部模式选择器)",
                "in_settings": "boolean (可选，true 进入设置视图，false 退出设置返回主模式)",
                "settings_section": "general | engine | capture | ai | data (可选，进入设置页后定位到的分区)",
                "shaping_tab": "overview | pipes | apps | rules | connections (可选，切换流控导航页签)",
                "detail_kind": "pipe | app | rule (可选，打开对应详情页，需配 detail_id)",
                "detail_id": "string (可选)",
                "capture_flow_id": "integer (可选，在抓包界面选中并打开指定流详情)",
                "api_tab_id": "string (可选，激活指定打开的接口标签页)",
                "api_request_id": "string (可选，在接口调试中打开已保存接口)",
                "api_request_tab": "params | body | headers | auth | assert | scripts | docs | settings (可选)",
                "api_response_tab": "body | headers | cookies | wire | tests | timing (可选)",
                "api_sidebar_section": "collections | history (可选)",
                "search_query": "string (可选，更新流控全局搜索关键字)",
                "window_visible": "boolean (可选，显示/隐藏主窗口)",
                "back": "boolean (可选，执行界面返回上一页)"
            }),
            examples: || json!([{ "mode": "capture" }, { "in_settings": true, "settings_section": "capture" }]),
        },
        CapDef {
            name: "list_pipes",
            category: "pipe",
            summary: "列出全部可复用限速/弱网管道预设及其实时带宽、延迟、抖动和丢包参数。",
            mutating: false,
            dangerous: false,
            tags: &["pipe", "list", "bandwidth"],
            keywords: "管道 列表 弱网 预设 限速 延迟 丢包 list pipe group",
            include_dsl: false,
            parameters: || json!({}),
            examples: || json!([{}]),
        },
        CapDef {
            name: "create_pipe",
            category: "pipe",
            summary: "创建新的限速/延迟/丢包或阻断复用管道（Preset Pipe）。",
            mutating: true,
            dangerous: false,
            tags: &["pipe", "create", "throttle", "weak-network"],
            keywords: "新建 创建 管道 限速 延迟 丢包 弱网 抖动 上传 下载 create pipe throttle latency loss",
            include_dsl: false,
            parameters: || pipe_params(true),
            examples: || json!([{ "name": "3G 弱网限速", "down_mbps": 2.5, "up_kbps": 512, "latency_ms": 120, "loss_pct": 2 }]),
        },
        CapDef {
            name: "update_pipe",
            category: "pipe",
            summary: "按 pipe_id 或 pipe_name 修改现有管道的限速、弱网或启用状态。",
            mutating: true,
            dangerous: false,
            tags: &["pipe", "update", "throttle"],
            keywords: "修改 编辑 更新 管道 限速 延迟 丢包 update pipe bandwidth latency loss",
            include_dsl: false,
            parameters: || pipe_params(false),
            examples: || json!([{ "pipe_name": "3G 弱网限速", "latency_ms": 200 }]),
        },
        CapDef {
            name: "delete_pipe",
            category: "pipe",
            summary: "删除指定管道（绑定该管道的应用/规则会无损转为独立自定义参数）。",
            mutating: true,
            dangerous: true,
            tags: &["pipe", "delete"],
            keywords: "删除 移除 管道 delete pipe",
            include_dsl: false,
            parameters: || json!({ "pipe_id": "string (与 pipe_name 二选一)", "pipe_name": "string" }),
            examples: || json!([{ "pipe_name": "3G 弱网限速" }]),
        },
        CapDef {
            name: "list_apps",
            category: "app",
            summary: "列出全部已配置的应用级控流规则、绑定管道、子进程继承与在线状态。",
            mutating: false,
            dangerous: false,
            tags: &["app", "process", "list"],
            keywords: "应用 进程 列表 规则 程序 app list process",
            include_dsl: false,
            parameters: || json!({}),
            examples: || json!([{}]),
        },
        CapDef {
            name: "list_running_processes",
            category: "app",
            summary: "扫描当前 Windows 正在运行的进程列表（含 PID、完整 exe 路径和子进程数）。",
            mutating: false,
            dangerous: false,
            tags: &["process", "scan", "app"],
            keywords: "运行 进程 扫描 路径 exe pid running process scan",
            include_dsl: false,
            parameters: || json!({
                "query": "string (可选，按进程名或路径过滤)",
                "refresh": "boolean (可选，是否强制刷新系统快照)",
                "limit": "integer (可选，默认 50)"
            }),
            examples: || json!([{ "query": "chrome", "refresh": true }]),
        },
        CapDef {
            name: "add_app",
            category: "app",
            summary: "新增（或按 upsert 更新）应用/进程树/目录通配规则，绑定管道或内联限速参数。",
            mutating: true,
            dangerous: false,
            tags: &["app", "create", "throttle", "block"],
            keywords: "添加 应用 程序 限速 子进程 阻断 通配符 目录 add app throttle block",
            include_dsl: false,
            parameters: || json!({
                "name": "string (例如 chrome.exe)",
                "exe_path": "string (可选完整路径或目录通配路径)",
                "is_wildcard": "boolean (可选)",
                "pipe_id": "string (可选)",
                "pipe_name": "string (可选，绑定已有管道名称)",
                "include_children": "boolean (默认 true，包含子进程)",
                "child_bucket_mode": "sharedWithParent | perProcess",
                "enabled": "boolean",
                "action": "allow | block",
                "down_kbps": "number | null",
                "down_mbps": "number | null",
                "up_kbps": "number | null",
                "up_mbps": "number | null",
                "latency_ms": "number",
                "jitter_ms": "number",
                "loss_pct": "number",
                "countdown_minutes": "integer | null",
                "upsert": "boolean (默认 true)"
            }),
            examples: || json!([{ "name": "chrome.exe", "down_mbps": 5, "latency_ms": 80, "include_children": true }]),
        },
        CapDef {
            name: "update_app",
            category: "app",
            summary: "修改已有应用的绑定管道、独立限速/延迟/丢包、子进程策略或阻断状态。",
            mutating: true,
            dangerous: false,
            tags: &["app", "update", "throttle"],
            keywords: "更新 修改 应用 限速 延迟 丢包 绑定管道 update app",
            include_dsl: false,
            parameters: || json!({
                "app_id": "string (与 name 二选一)",
                "name": "string",
                "enabled": "boolean",
                "include_children": "boolean",
                "child_bucket_mode": "sharedWithParent | perProcess",
                "pipe_id": "string | null (传 null 脱离管道改为自定义)",
                "pipe_name": "string",
                "follow_pipe": "boolean",
                "action": "allow | block",
                "down_kbps": "number | null",
                "down_mbps": "number | null",
                "up_kbps": "number | null",
                "up_mbps": "number | null",
                "latency_ms": "number",
                "jitter_ms": "number",
                "loss_pct": "number",
                "countdown_minutes": "integer | null"
            }),
            examples: || json!([{ "name": "chrome.exe", "down_mbps": 2 }]),
        },
        CapDef {
            name: "delete_app",
            category: "app",
            summary: "删除指定应用控流规则。",
            mutating: true,
            dangerous: true,
            tags: &["app", "delete"],
            keywords: "删除 移除 应用 规则 delete app",
            include_dsl: false,
            parameters: || json!({ "app_id": "string (与 name 二选一)", "name": "string" }),
            examples: || json!([{ "name": "chrome.exe" }]),
        },
        CapDef {
            name: "list_rules",
            category: "rule",
            summary: "按优先级顺序列出全部 Cloudflare Wirefilter 表达式匹配规则。",
            mutating: false,
            dangerous: false,
            tags: &["rule", "wirefilter", "list"],
            keywords: "规则 列表 表达式 优先级 wirefilter list rules",
            include_dsl: false,
            parameters: || json!({}),
            examples: || json!([{}]),
        },
        CapDef {
            name: "validate_expression",
            category: "rule",
            summary: "校验 Cloudflare Wirefilter 表达式语法、返回规范化格式与当前实时连接命中数。",
            mutating: false,
            dangerous: false,
            tags: &["rule", "wirefilter", "validate"],
            keywords: "校验 表达式 语法 wirefilter wireshark validate expression check",
            include_dsl: true,
            parameters: || json!({ "expression": "string (必填，Wirefilter 过滤表达式)" }),
            examples: || json!([{ "expression": "app == \"chrome.exe\" and dst.port in {80 443}" }]),
        },
        CapDef {
            name: "create_rule",
            category: "rule",
            summary: "创建 Cloudflare Wirefilter 流量规则（按端口/IP/域名/协议/进程树匹配并绑定管道或限速）。",
            mutating: true,
            dangerous: false,
            tags: &["rule", "create", "wirefilter", "port", "ip"],
            keywords: "新建 创建 规则 表达式 端口 ip 域名 协议 wirefilter create rule port",
            include_dsl: true,
            parameters: || json!({
                "name": "string (必填)",
                "expression": "string (必填，有效 Wirefilter 表达式)",
                "conflict_mode": "override | stack",
                "enabled": "boolean",
                "pipe_id": "string (可选)",
                "pipe_name": "string (可选)",
                "action": "allow | block",
                "down_kbps": "number | null",
                "down_mbps": "number | null",
                "up_kbps": "number | null",
                "up_mbps": "number | null",
                "latency_ms": "number",
                "jitter_ms": "number",
                "loss_pct": "number",
                "countdown_minutes": "integer | null"
            }),
            examples: || json!([{ "name": "HTTPS 外网弱网", "expression": "dst.port in {80 443} and not dst.ip in $lan", "pipe_name": "3G 移动弱网" }]),
        },
        CapDef {
            name: "update_rule",
            category: "rule",
            summary: "修改已有 Wirefilter 规则的名称、表达式、冲突策略、绑定管道或自定义限速。",
            mutating: true,
            dangerous: false,
            tags: &["rule", "update", "wirefilter"],
            keywords: "修改 更新 规则 表达式 管道 限速 update rule wirefilter",
            include_dsl: true,
            parameters: || json!({
                "rule_id": "string (与 name 二选一)",
                "name": "string",
                "new_name": "string",
                "enabled": "boolean",
                "expression": "string",
                "conflict_mode": "override | stack",
                "pipe_id": "string | null",
                "pipe_name": "string",
                "action": "allow | block",
                "down_kbps": "number | null",
                "down_mbps": "number | null",
                "up_kbps": "number | null",
                "up_mbps": "number | null",
                "latency_ms": "number",
                "jitter_ms": "number",
                "loss_pct": "number",
                "countdown_minutes": "integer | null"
            }),
            examples: || json!([{ "name": "HTTPS 外网弱网", "enabled": false }]),
        },
        CapDef {
            name: "reorder_rule",
            category: "rule",
            summary: "调整 Wirefilter 规则的 1-based 匹配优先级顺序。",
            mutating: true,
            dangerous: false,
            tags: &["rule", "priority"],
            keywords: "优先级 排序 调整 顺序 rule priority reorder",
            include_dsl: false,
            parameters: || json!({
                "rule_id": "string (与 name 二选一)",
                "name": "string",
                "priority": "integer (必填，从 1 开始)"
            }),
            examples: || json!([{ "name": "HTTPS 外网弱网", "priority": 1 }]),
        },
        CapDef {
            name: "delete_rule",
            category: "rule",
            summary: "删除指定 Wirefilter 过滤规则。",
            mutating: true,
            dangerous: true,
            tags: &["rule", "delete"],
            keywords: "删除 移除 规则 delete rule",
            include_dsl: false,
            parameters: || json!({ "rule_id": "string (与 name 二选一)", "name": "string" }),
            examples: || json!([{ "name": "HTTPS 外网弱网" }]),
        },
        CapDef {
            name: "list_connections",
            category: "diagnostics",
            summary: "查看当前系统活跃 TCP 连接并按应用、目标 IP/端口或 Wirefilter 表达式过滤。",
            mutating: false,
            dangerous: false,
            tags: &["connections", "socket", "diagnostics"],
            keywords: "连接 监控 端口 排查 socket connections monitor filter",
            include_dsl: true,
            parameters: || json!({
                "app": "string (可选)",
                "remote_addr": "string (可选)",
                "remote_port": "integer (可选)",
                "expression": "string (可选，Wirefilter 过滤表达式)",
                "limit": "integer (默认 50)"
            }),
            examples: || json!([{ "app": "chrome.exe", "limit": 20 }]),
        },
        CapDef {
            name: "trace_connection",
            category: "diagnostics",
            summary: "对指定连接或模拟五元组执行分层命中链路诊断（绕过 -> 规则 -> 应用 -> 有效管道）。",
            mutating: false,
            dangerous: false,
            tags: &["trace", "diagnostics", "debug"],
            keywords: "诊断 追踪 命中 链路 为什么 没生效 trace debug connection rule",
            include_dsl: true,
            parameters: || json!({
                "connection_id": "string (可选，实时连接 ID)",
                "app_name": "string (可选，模拟连接时使用)",
                "remote_addr": "string",
                "remote_port": "integer",
                "local_addr": "string",
                "local_port": "integer",
                "protocol": "TCP | UDP | ICMP",
                "direction": "outbound | inbound",
                "remote_domain": "string"
            }),
            examples: || json!([{ "app_name": "chrome.exe", "remote_addr": "1.1.1.1", "remote_port": 443, "protocol": "TCP" }]),
        },
        CapDef {
            name: "export_config",
            category: "settings",
            summary: "导出 MioWire 流控 JSON 快照（管道、应用、规则、偏好）或 API 工作区 JSON 快照（集合、目录、环境、全局变量）。",
            mutating: false,
            dangerous: false,
            tags: &["export", "backup", "api", "shaping"],
            keywords: "导出 备份 配置 json 接口集合 export config workspace",
            include_dsl: false,
            parameters: || json!({
                "scope": "all | shaping | api (可选，默认 all；all 同时返回流控与 API 工作区导出 JSON)"
            }),
            examples: || json!([{ "scope": "all" }]),
        },
        CapDef {
            name: "import_config",
            category: "settings",
            summary: "导入 MioWire 流控 JSON 配置快照或重置全部偏好设置（会覆盖当前配置，请先 dryRun 确认）。",
            mutating: true,
            dangerous: true,
            tags: &["import", "restore", "reset", "settings"],
            keywords: "导入 恢复 重置 配置 备份 import config reset preferences",
            include_dsl: false,
            parameters: || json!({
                "action": "import_shaping | reset_preferences (默认 import_shaping)",
                "config_json": "string (当 action=import_shaping 时必填，完整的配置快照 JSON)"
            }),
            examples: || json!([{ "action": "reset_preferences" }]),
        },
        CapDef {
            name: "get_capture_status",
            category: "capture",
            summary: "读取网络抓包代理运行状态、监听端口、系统代理开关、Root CA 信任状态、二级上游代理（Clash/v2rayN）、QUIC 降级开关及已抓包总数。",
            mutating: false,
            dangerous: false,
            tags: &["capture", "proxy", "status", "ca", "upstream"],
            keywords: "抓包 代理 状态 端口 证书 ca 上游 clash quic capture proxy status",
            include_dsl: false,
            parameters: || json!({
                "detect_upstreams": "boolean (可选，是否顺带扫描本机常见代理端口如 7890/10808)"
            }),
            examples: || json!([{ "detect_upstreams": true }]),
        },
        CapDef {
            name: "set_capture_state",
            category: "capture",
            summary: "启停网络抓包代理、暂停/继续录制，或修改监听端口、系统代理接管、HTTPS 解密、QUIC 自动降级、二级上游代理与透传白名单（不会静默安装根证书）。",
            mutating: true,
            dangerous: false,
            tags: &["capture", "proxy", "start", "stop", "upstream", "quic"],
            keywords: "开启 启动 停止 抓包 暂停 录制 代理 端口 上游 clash socks5 quic 降级 白名单 start stop capture proxy",
            include_dsl: false,
            parameters: || json!({
                "running": "boolean (可选，true 启动抓包代理，false 停止抓包并恢复系统代理)",
                "recording": "boolean (可选，true 继续录制，false 暂停录制)",
                "port": "integer (可选，1024..65535，默认 9080)",
                "system_proxy": "boolean (可选，是否自动接管系统代理)",
                "decrypt_https": "boolean (可选，是否开启 HTTPS MITM 解密；需用户已在界面安装信任 Root CA)",
                "upstream_bypass": "string[] (可选，不走二级上游代理的域名/IP 通配符列表)",
                "strip_alt_svc": "boolean (可选，剥离 Alt-Svc 响应头引导从 H3 降级为 H2)",
                "block_quic_udp443": "boolean (可选，抓包运行期间通过驱动阻断 UDP 443 强制 QUIC 降级)",
                "upstream_mode": "direct | http | socks5 (可选，二级上游代理模式)",
                "upstream_host": "string (可选，如 127.0.0.1)",
                "upstream_port": "integer (可选，如 7890 或 10808)",
                "bypass_hosts": "string[] (可选，HTTPS 透传不解密域名通配符列表)",
                "open_script_dialog": "boolean (可选，是否在抓包界面打开/关闭重写脚本编辑弹窗)",
                "switch_ui": "boolean (可选，是否将 MioWire 主界面切换到网络抓包模式)"
            }),
            examples: || json!([{ "running": true, "system_proxy": true, "upstream_mode": "http", "upstream_host": "127.0.0.1", "upstream_port": 7890 }]),
        },
        CapDef {
            name: "manage_capture_scripts",
            category: "capture",
            summary: "查看、添加、修改、启停或删除网络抓包 QuickJS 请求/响应重写脚本规则（修改后实时下发代理数据面并刷新界面）。",
            mutating: true,
            dangerous: false,
            tags: &["capture", "script", "rewrite", "intercept", "quickjs"],
            keywords: "抓包 脚本 重写 拦截 mock 修改 请求 响应 quickjs capture script rewrite intercept",
            include_dsl: false,
            parameters: || json!({
                "action": "list | add | update | delete | toggle | clear (默认 list)",
                "rule_id": "string (update/delete/toggle 必填)",
                "name": "string (add 建议提供，规则名称)",
                "enabled": "boolean (可选，默认 true)",
                "url_pattern": "string (匹配 URL 通配符/子串，如 *api.example.com*)",
                "method_filter": "string (可选，留空/ALL 匹配全部，或 GET/POST 等)",
                "phase": "onRequest | onResponse | both (可选，默认 onRequest)",
                "code": "string (QuickJS 脚本代码，支持 async function onRequest(ctx)/onResponse(ctx))",
                "open_dialog_in_ui": "boolean (可选，是否在抓包界面打开脚本弹窗并选中该规则)",
                "switch_ui": "boolean (可选，是否切换到抓包模式)"
            }),
            examples: || json!([{
                "action": "add",
                "name": "注入调试头",
                "url_pattern": "*httpbin.org*",
                "phase": "onRequest",
                "code": "function onRequest(ctx) { ctx.headers['X-MioWire-Rewrite'] = '1'; }"
            }]),
        },
        CapDef {
            name: "manage_capture_breakpoints",
            category: "capture",
            summary: "管理抓包交互式断点规则（启用/关闭总开关、添加/更新/删除请求或响应断点规则）。",
            mutating: true,
            dangerous: false,
            tags: &["capture", "breakpoint", "intercept", "debug"],
            keywords: "抓包 断点 拦截 暂停 改包 reqable breakpoint intercept pause",
            include_dsl: false,
            parameters: || json!({
                "action": "list | set_enabled | add | update | delete | toggle | clear (默认 list)",
                "enabled": "boolean (set_enabled 时控制总开关；add/update/toggle 时控制规则开关)",
                "rule_id": "string (update/delete/toggle 必填)",
                "name": "string (可选，断点规则名称)",
                "url_pattern": "string (URL 通配符或子串，默认 *)",
                "methods": "string[] | string (可选 HTTP 方法列表)",
                "break_on_request": "boolean (是否在请求发出前暂停)",
                "break_on_response": "boolean (是否在响应返回客户端前暂停)",
                "open_dialog_in_ui": "boolean (可选，是否在抓包界面打开断点规则管理弹窗)",
                "switch_ui": "boolean (可选，是否切换到抓包模式)"
            }),
            examples: || json!([{ "action": "add", "name": "登录接口断点", "url_pattern": "*login*", "break_on_request": true, "break_on_response": true }]),
        },
        CapDef {
            name: "resolve_capture_breakpoint",
            category: "capture",
            summary: "查看当前命中断点而暂停的请求/响应列表，或执行继续放行（可选修改 Method/URL/Status/Headers/Body）、本地返回 Mock 或中止请求，也支持一键全部放行。",
            mutating: true,
            dangerous: false,
            tags: &["capture", "breakpoint", "continue", "abort", "mock"],
            keywords: "断点 放行 修改 拦截 放过 中止 breakpoint resolve continue mock abort",
            include_dsl: false,
            parameters: || json!({
                "action": "list_pending | resolve | release_all (默认 list_pending)",
                "breakpoint_id": "integer (action=resolve 时可选，默认取当前首个暂停项)",
                "resolution_action": "continue | abort | mock (action=resolve 时可选，默认 continue)",
                "method": "string (修改后的 HTTP 方法)",
                "url": "string (修改后的请求 URL)",
                "status": "integer (修改或 Mock 的 HTTP 状态码)",
                "headers": "object | Array<{name, value}> (修改后的请求/响应头)",
                "body": "string (修改或 Mock 的报文体文本)",
                "open_dialog_in_ui": "boolean (可选，是否在抓包界面打开交互式改包弹窗)"
            }),
            examples: || json!([{ "action": "resolve", "resolution_action": "continue", "body": "{\"ok\":true}" }]),
        },
        CapDef {
            name: "import_export_capture_har",
            category: "capture",
            summary: "导出已抓包请求为标准 HAR 1.2 JSON，或导入外部 HAR 1.2 文件到抓包列表并实时刷新界面。",
            mutating: true,
            dangerous: false,
            tags: &["capture", "har", "import", "export"],
            keywords: "抓包 har 导出 导入 归档 export import capture har json",
            include_dsl: false,
            parameters: || json!({
                "action": "export | import (必填)",
                "har_json": "string (action=import 时必填，HAR 1.2 JSON 字符串)",
                "limit": "integer (可选，导出条数上限，默认 200)",
                "switch_ui": "boolean (可选，import 后是否切换到抓包界面)"
            }),
            examples: || json!([{ "action": "export", "limit": 50 }]),
        },
        CapDef {
            name: "list_capture_flows",
            category: "capture",
            summary: "按关键词、域名、进程名、分类（http/json/ws/sse/error）、HTTP 方法或状态码范围检索最近抓包摘要及域名/进程统计。",
            mutating: false,
            dangerous: false,
            tags: &["capture", "flows", "list", "search", "http", "ws", "sse"],
            keywords: "抓包 列表 搜索 请求 接口 报错 状态码 域名 进程 list capture flows http https ws sse",
            include_dsl: false,
            parameters: || json!({
                "search": "string (可选，匹配 URL、Host、Path、状态码或 Content-Type)",
                "search_body": "boolean (可选，是否同时搜索请求/响应 Body 文本，默认 false)",
                "category": "all | http | json | text | media | ws | sse | error (可选，默认 all)",
                "host": "string (可选，按域名过滤，如 api.example.com)",
                "process": "string (可选，按来源进程名过滤，如 chrome.exe)",
                "method": "string (可选，按 HTTP 方法过滤，如 GET / POST)",
                "status_min": "integer (可选，最小状态码，如 400 或 500)",
                "status_max": "integer (可选，最大状态码，如 599)",
                "only_errors": "boolean (可选，仅返回状态码 >=400 或传输报错的记录)",
                "limit": "integer (可选，1..100，默认 50)"
            }),
            examples: || json!([{ "host": "api.example.com", "only_errors": true, "limit": 20 }]),
        },
        CapDef {
            name: "get_capture_flow_detail",
            category: "capture",
            summary: "读取单条抓包记录的完整请求/响应头、Query、Cookie、解码后 Body 文本、WebSocket 帧、SSE 事件流与分段耗时（默认自动脱敏敏感凭证）。",
            mutating: false,
            dangerous: false,
            tags: &["capture", "detail", "headers", "body", "timing", "ws", "sse"],
            keywords: "抓包 详情 请求头 响应头 请求体 响应体 body header cookie 耗时 ws sse flow detail",
            include_dsl: false,
            parameters: || json!({
                "flow_id": "integer (必填，抓包记录 ID)",
                "max_body_chars": "integer (可选，单侧 Body 最大返回字符数，默认 16384，上限 65536)",
                "include_frames": "boolean (可选，是否包含 WS 帧与 SSE 事件，默认 true)",
                "select_in_ui": "boolean (可选，是否在界面中定位并打开该条详情抽屉，默认 false)"
            }),
            examples: || json!([{ "flow_id": 12, "max_body_chars": 16384 }]),
        },
        CapDef {
            name: "clear_capture_flows",
            category: "capture",
            summary: "清空全部抓包记录（传 all=true）或删除指定单条抓包记录（传 flow_id）并回收本地缓存。",
            mutating: true,
            dangerous: true,
            tags: &["capture", "clear", "delete"],
            keywords: "清空 删除 抓包 记录 clear delete capture flows",
            include_dsl: false,
            parameters: || json!({
                "flow_id": "integer (可选，仅删除指定记录)",
                "all": "boolean (可选，清空全部记录时须传 true)"
            }),
            examples: || json!([{ "all": true }]),
        },
        CapDef {
            name: "replay_capture_flow",
            category: "capture",
            summary: "原样重发已有抓包请求，或覆盖 Method / URL / Headers / Body 后发送调试请求，新事务自动记入抓包列表并返回新记录摘要。",
            mutating: true,
            dangerous: false,
            tags: &["capture", "replay", "repeat", "request", "debug"],
            keywords: "重发 重放 发送 调试 修改请求 replay repeat request capture",
            include_dsl: false,
            parameters: || json!({
                "flow_id": "integer (可选，基于该抓包记录重发；未覆盖的原始请求头会自动保留)",
                "method": "string (可选，HTTP 方法，如 GET / POST)",
                "url": "string (无 flow_id 时必填，完整 http:// 或 https:// URL)",
                "headers": "object | Array<{name, value}> (可选，附加或覆盖的请求头)",
                "body": "string (可选，覆盖请求体文本)"
            }),
            examples: || json!([{ "flow_id": 12, "body": "{\"retry\":true}" }]),
        },
        CapDef {
            name: "export_capture_curl",
            category: "capture",
            summary: "将指定抓包请求导出为 cURL 命令行字符串（遵循抓包凭证自动脱敏开关）。",
            mutating: false,
            dangerous: false,
            tags: &["capture", "curl", "export"],
            keywords: "导出 复制 curl 命令 export capture curl",
            include_dsl: false,
            parameters: || json!({ "flow_id": "integer (必填，抓包记录 ID)" }),
            examples: || json!([{ "flow_id": 12 }]),
        },
        CapDef {
            name: "list_api_collections",
            category: "api",
            summary: "列出接口调试工作台的目录树、已保存请求、当前激活环境及环境变量列表（secret 类型变量自动掩码）。",
            mutating: false,
            dangerous: false,
            tags: &["api", "collection", "environment", "list"],
            keywords: "接口 调试 集合 文件夹 环境变量 列表 api lab collection env list",
            include_dsl: false,
            parameters: || json!({
                "folder_id": "string (可选，按目录 ID 过滤)"
            }),
            examples: || json!([{}]),
        },
        CapDef {
            name: "save_api_request",
            category: "api",
            summary: "向接口集合新增或更新请求（完整支持鉴权、声明式断言、变量提取、文档与目录树），也可从 cURL / OpenAPI JSON / 抓包流 ID 导入并同步已打开标签页。",
            mutating: true,
            dangerous: false,
            tags: &["api", "collection", "save", "import", "curl", "openapi", "capture"],
            keywords: "保存 导入 接口 集合 curl openapi swagger 抓包 鉴权 断言 提取 save api request collection",
            include_dsl: false,
            parameters: || json!({
                "request_id": "string (可选，传入则更新已有请求并实时同步已打开标签页)",
                "from_capture_flow_id": "integer (可选，从指定抓包记录直接转为集合接口)",
                "name": "string (新增请求时建议提供)",
                "folder_id": "string | null (可选，指定目标目录 ID，null 放到根目录)",
                "folder_name": "string (可选，按目录名查找或新建文件夹)",
                "method": "GET | POST | PUT | PATCH | DELETE | HEAD | OPTIONS | WS",
                "url": "string (支持 {{变量}} 占位符与 :pathParam)",
                "headers": "object | Array<{name, value}> (可选)",
                "body": "string (可选)",
                "body_mode": "none | json | urlencoded | multipart | raw (可选)",
                "auth": "object ({ type: 'none'|'bearer'|'basic'|'apikey', bearerToken?, basicUsername?, basicPassword?, apiKeyName?, apiKeyValue?, apiKeyIn? })",
                "assertions": "Array<{ name?, target: 'status'|'jsonpath'|'header'|'body'|'durationMs', expression?, op: 'eq'|'neq'|'contains'|'lt'|'gt'|'exists'|'notEmpty', expected?, enabled? }>",
                "extractions": "Array<{ variableKey, source: 'jsonpath'|'header'|'cookie', expression, enabled? }>",
                "options": "object ({ timeoutMs?, followRedirects?, verifyTls?, httpVersion?: 'auto'|'http1'|'http2'|'http3' })",
                "docs": "string (可选，接口 Markdown 说明文档)",
                "pre_script": "string (可选，QuickJS 前置签名脚本)",
                "post_script": "string (可选，QuickJS 响应断言/提变量脚本)",
                "curl": "string (可选，直接传 cURL 命令自动解析导入)",
                "openapi_json": "string (可选，OpenAPI 3.x / Postman JSON 导入)",
                "open_in_ui": "boolean (可选，是否在接口调试界面打开)"
            }),
            examples: || json!([{ "name": "健康检查", "method": "GET", "url": "{{base_url}}/api/ai/health", "open_in_ui": true }]),
        },
        CapDef {
            name: "run_api_request",
            category: "api",
            summary: "使用当前环境变量、鉴权、quickjs-jit 前/后置脚本及声明式断言执行已保存接口或临时请求，并实时同步打开的标签页结果与历史记录。",
            mutating: true,
            dangerous: false,
            tags: &["api", "run", "test", "script", "assertion"],
            keywords: "运行 执行 接口 测试 请求 断言 脚本 quickjs run api test request script",
            include_dsl: false,
            parameters: || json!({
                "request_id": "string (可选，按 ID 执行已保存接口；若界面已打开该接口将同步刷新其响应区)",
                "name": "string (可选，按名称匹配已保存接口)",
                "method": "string (临时请求或覆盖方法，如 GET/POST)",
                "url": "string (无 request_id/name 时必填，支持 {{变量}})",
                "params": "object | Array<{name, value}> (可选，附加/覆盖 Query 参数)",
                "headers": "object | Array<{name, value}> (可选)",
                "body": "string (可选)",
                "body_mode": "none | json | urlencoded | multipart | raw (可选)",
                "auth": "object (可选，临时覆盖鉴权配置)",
                "assertions": "Array<object> (可选，覆盖或追加声明式断言)",
                "extractions": "Array<object> (可选，覆盖声明式变量提取)",
                "pre_script": "string (可选，覆盖前置脚本)",
                "post_script": "string (可选，覆盖后置断言/提变量脚本)",
                "timeout_ms": "integer (可选，默认 30000)",
                "follow_redirects": "boolean (可选，默认 true)",
                "verify_tls": "boolean (可选，默认 true；自签名本地 HTTPS 可传 false)",
                "http_version": "auto | http1 | http2 | http3 (可选，默认 auto；http3 走原生 QUIC 协议)",
                "open_in_ui": "boolean (可选，执行后切换界面并展示该请求与实时响应结果)"
            }),
            examples: || json!([{ "method": "GET", "url": "https://httpbin.org/get", "post_script": "ctx.test('status 200', () => ctx.expect(ctx.response.status).toBe(200));" }]),
        },
        CapDef {
            name: "manage_api_folder",
            category: "api",
            summary: "创建、重命名、移动、展开/折叠、删除接口集合目录，或配置目录级公共 QuickJS 前置/后置脚本。",
            mutating: true,
            dangerous: false,
            tags: &["api", "folder", "collection", "script", "tree"],
            keywords: "目录 文件夹 集合 分组 公共脚本 移动 排序 重命名 api folder collection tree script",
            include_dsl: false,
            parameters: || json!({
                "action": "list | create | rename | update_scripts | move | delete | toggle_expand | open_script_dialog (默认 list)",
                "folder_id": "string (除 list/create 外通常必填)",
                "name": "string (create/rename 必填)",
                "parent_id": "string | null (create/move 可选，父目录 ID)",
                "position": "inside | before | after (move 可选，默认 inside)",
                "pre_script": "string (update_scripts 可选，QuickJS 目录前置脚本)",
                "post_script": "string (update_scripts 可选，QuickJS 目录后置脚本)",
                "expanded": "boolean (toggle_expand 可选)",
                "open_in_ui": "boolean (可选，切换到接口调试模式并展开目标目录)"
            }),
            examples: || json!([{ "action": "create", "name": "用户中心" }]),
        },
        CapDef {
            name: "delete_api_request",
            category: "api",
            summary: "删除已保存的接口，关闭接口调试标签页，或清空请求历史记录（危险操作建议先 dryRun）。",
            mutating: true,
            dangerous: true,
            tags: &["api", "delete", "history", "tab"],
            keywords: "删除 移除 清空 接口 历史 标签页 delete api request history tab",
            include_dsl: false,
            parameters: || json!({
                "action": "delete_request | close_tab | clear_history (必填)",
                "request_id": "string (action=delete_request 必填)",
                "tab_id": "string (action=close_tab 必填)"
            }),
            examples: || json!([{ "action": "clear_history" }]),
        },
        CapDef {
            name: "manage_api_environment",
            category: "api",
            summary: "查看/切换激活环境、增删改环境变量（含 Postman 环境 JSON 导入）、全局变量、运行时提取变量及 Cookie 罐，顶部环境切换器与面板实时同步。",
            mutating: true,
            dangerous: false,
            tags: &["api", "environment", "variable", "cookie", "postman"],
            keywords: "环境 切换 变量 全局变量 运行时变量 cookie postman environment vars",
            include_dsl: false,
            parameters: || json!({
                "action": "list | set_active | upsert_env | delete_env | import_postman_env | set_global_vars | clear_runtime_vars | clear_cookies (默认 list)",
                "env_id": "string | null (set_active/upsert_env/delete_env 可选或必填)",
                "name": "string (upsert_env 新建环境名称)",
                "is_production": "boolean (可选，标记生产环境，修改请求触发安全确认)",
                "color": "green | blue | orange | red | purple | cyan (可选)",
                "variables": "Array<{key, value, enabled?, secret?}> | object (upsert_env 或 set_global_vars 使用)",
                "postman_env_json": "string (action=import_postman_env 必填)"
            }),
            examples: || json!([{ "action": "upsert_env", "name": "Staging", "variables": { "base_url": "https://staging.example.com" } }]),
        },
        CapDef {
            name: "validate_js_script",
            category: "api",
            summary: "使用 MioWire 内置 QuickJS 引擎即时预编译校验抓包重写脚本、接口前置/后置脚本或目录公共脚本的语法错误与入口函数。",
            mutating: false,
            dangerous: false,
            tags: &["script", "quickjs", "validate", "lint"],
            keywords: "校验 脚本 语法 编译 quickjs validate syntax lint",
            include_dsl: false,
            parameters: || json!({
                "kind": "capture | api_pre | api_post | api_folder_pre | api_folder_post (必填)",
                "code": "string (必填，要检查的 JavaScript 代码)"
            }),
            examples: || json!([{ "kind": "api_post", "code": "ctx.test('ok', () => ctx.expect(ctx.response.status).toBe(200));" }]),
        },
        CapDef {
            name: "generate_api_code",
            category: "api",
            summary: "将已保存接口、指定抓包请求或临时请求描述导出为 cURL / JavaScript fetch / Python requests / Rust reqwest 代码片段。",
            mutating: false,
            dangerous: false,
            tags: &["api", "code", "curl", "fetch", "python", "rust"],
            keywords: "生成 代码 片段 curl fetch python rust reqwest generate code",
            include_dsl: false,
            parameters: || json!({
                "target": "curl | fetch | python | rust (可选，默认 curl)",
                "request_id": "string (可选，基于已保存接口生成)",
                "from_capture_flow_id": "integer (可选，基于指定抓包流生成)",
                "method": "string (临时请求可传，默认 GET)",
                "url": "string (临时请求可传)",
                "headers": "object | Array<{name, value}> (可选)",
                "body": "string (可选)",
                "body_mode": "none | json | urlencoded | multipart | raw (可选)"
            }),
            examples: || json!([{ "target": "curl", "method": "GET", "url": "https://httpbin.org/get" }]),
        },
        CapDef {
            name: "run_api_collection",
            category: "api",
            summary: "顺序批量运行指定目录或自定义接口列表（支持多轮迭代、请求间隔、遇错停止与变量/Cookie 串联），并返回测试汇总报告。",
            mutating: true,
            dangerous: false,
            tags: &["api", "runner", "collection", "batch", "test"],
            keywords: "批量 运行 集合 目录 测试 runner collection batch iteration report",
            include_dsl: false,
            parameters: || json!({
                "folder_id": "string (可选，只运行指定目录及其子目录；省略则运行全部集合)",
                "request_ids": "string[] (可选，指定按顺序执行的 Saved 接口 ID 列表)",
                "iterations": "integer (可选，迭代次数 1..20，默认 1)",
                "delay_ms": "integer (可选，请求间隔毫秒 0..5000，默认 0)",
                "stop_on_error": "boolean (可选，任意接口或断言失败时立即停止，默认 false)",
                "open_runner_in_ui": "boolean (可选，是否在界面弹出集合运行器实时观察结果)"
            }),
            examples: || json!([{ "iterations": 1, "stop_on_error": false }]),
        },
    ];
    CAPS
}

pub(super) fn find_capability(name: &str) -> Option<&'static CapDef> {
    capabilities().iter().find(|c| c.name == name)
}

pub(super) fn compact_capabilities_json() -> Value {
    Value::Array(
        capabilities()
            .iter()
            .map(|c| {
                json!({
                    "name": c.name,
                    "category": c.category,
                    "summary": c.summary,
                    "mutating": c.mutating,
                    "dangerous": c.dangerous,
                    "tags": c.tags
                })
            })
            .collect(),
    )
}

pub(super) fn recommend_capabilities_json(intent: &str) -> Value {
    let trimmed = intent.trim().to_ascii_lowercase();
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();

    let mut scored: Vec<(i32, &'static CapDef)> = capabilities()
        .iter()
        .filter_map(|c| {
            if trimmed.is_empty() {
                return Some((1, c));
            }
            let haystack = format!(
                "{} {} {} {} {}",
                c.name,
                c.category,
                c.summary,
                c.tags.join(" "),
                c.keywords
            )
            .to_ascii_lowercase();

            let mut score = 0i32;
            if haystack.contains(&trimmed) {
                score += 10;
            }
            for tok in &tokens {
                if haystack.contains(tok) {
                    score += 4;
                }
            }
            // Match individual CJK characters / 2-grams so phrases like "给应用限速" hit
            if score == 0 {
                let chars: Vec<char> = trimmed.chars().filter(|ch| !ch.is_whitespace()).collect();
                for w in chars.windows(2) {
                    let gram: String = w.iter().collect();
                    if haystack.contains(&gram) {
                        score += 2;
                    }
                }
            }
            if score > 0 { Some((score, c)) } else { None }
        })
        .collect();

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.name.cmp(b.1.name)));
    let top: Vec<Value> = scored
        .into_iter()
        .take(10)
        .map(|(_, c)| {
            json!({
                "name": c.name,
                "category": c.category,
                "summary": c.summary,
                "mutating": c.mutating,
                "dangerous": c.dangerous,
                "tags": c.tags
            })
        })
        .collect();
    Value::Array(top)
}

pub(super) fn capability_detail_json(name: &str) -> Option<Value> {
    let c = find_capability(name)?;
    let mut obj = json!({
        "name": c.name,
        "category": c.category,
        "summary": c.summary,
        "mutating": c.mutating,
        "dangerous": c.dangerous,
        "tags": c.tags,
        "parameters": (c.parameters)(),
        "examples": (c.examples)()
    });
    if c.include_dsl {
        obj["dsl_reference"] = build_dsl_reference_json();
    }
    Some(obj)
}

pub(super) fn build_dsl_reference_json() -> Value {
    json!({
        "syntax": "Cloudflare Wirefilter DSL (with Wireshark field aliases)",
        "fields": [
            "app", "proc.path", "proc.parent", "proc.tree", "pid",
            "dst.ip", "src.ip", "dst.domain", "dst.port", "src.port",
            "tcp.dstport", "tcp.srcport", "udp.dstport", "udp.srcport",
            "proto", "dir", "outbound", "inbound", "tcp", "udp", "icmp",
            "ipv4", "ipv6", "is_lan", "is_dns", "pkt.len",
            "tcp.flags.syn", "tcp.flags.ack", "tcp.flags.rst", "tcp.flags.fin"
        ],
        "wireshark_aliases": [
            "ip.dst -> dst.ip",
            "ip.src -> src.ip",
            "http.host / tls.handshake.extensions_server_name -> dst.domain",
            "frame.len -> pkt.len",
            "tcp.flags.reset -> tcp.flags.rst"
        ],
        "named_lists": ["$lan", "$public", "$private", "$loopback", "$linklocal", "$multicast"],
        "operators_and_functions": [
            "== != > >= < <= and or not",
            "contains, wildcard, matches, in {80 443 8000..9000}",
            "starts_with(x, \"p\"), ends_with(x, \"s\"), lower(x), len(x)",
            "cidr(dst.ip, 24, 64), any(proc.tree[*] == \"pwsh.exe\")",
            "raw Windows paths: r#\"C:\\Program Files\"#"
        ]
    })
}

