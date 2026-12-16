use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::{ENV_PORT_VAR, PORT_RANGE_END, PORT_RANGE_START, SKILL_MARKER, SKILL_MARKER_FILE, SkillTargetStatus};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct PersistedConfig {
    pub(super) enabled: bool,
}

pub(super) fn random_hex(bytes_len: usize) -> String {
    let mut raw = vec![0u8; bytes_len];
    if getrandom::fill(&mut raw).is_err() {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(1);
        let mut x = now as u64 ^ 0x9e37_79b9_7f4a_7c15;
        for b in &mut raw {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            *b = (x & 0xff) as u8;
        }
    }
    let mut out = String::with_capacity(bytes_len * 2);
    for b in raw {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

pub(super) fn candidate_ports_from_override(env_val: Option<&str>) -> Vec<u16> {
    if let Some(raw) = env_val {
        if let Ok(port) = raw.trim().parse::<u16>() {
            if port >= 1024 {
                return vec![port];
            }
        }
    }
    (PORT_RANGE_START..=PORT_RANGE_END).collect()
}

pub(super) fn candidate_ports() -> Vec<u16> {
    let env_val = std::env::var(ENV_PORT_VAR).ok();
    candidate_ports_from_override(env_val.as_deref())
}

pub(super) fn active_port_range_label() -> String {
    let ports = candidate_ports();
    if ports.len() == 1 {
        format!("固定端口 {}（{}）", ports[0], ENV_PORT_VAR)
    } else {
        format!("{PORT_RANGE_START}–{PORT_RANGE_END}")
    }
}

fn config_file_path() -> PathBuf {
    if let Ok(appdata) = std::env::var("APPDATA") {
        if !appdata.trim().is_empty() {
            return PathBuf::from(appdata).join("MioWire").join("agent_api.json");
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        if !home.trim().is_empty() {
            return PathBuf::from(home).join(".miowire").join("agent_api.json");
        }
    }
    PathBuf::from("agent_api.json")
}

pub(super) fn home_dir_path() -> Option<PathBuf> {
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        if !home.trim().is_empty() {
            return Some(PathBuf::from(home));
        }
    }
    None
}

pub(super) struct SkillTargetSpec {
    pub(super) id: &'static str,
    pub(super) label: &'static str,
    pub(super) recommended: bool,
    detect_rel: &'static [&'static str],
    skill_rel: &'static [&'static str],
    display_path: &'static str,
}

fn skill_target_specs() -> &'static [SkillTargetSpec] {
    &[
        SkillTargetSpec {
            id: "agents",
            label: "Universal Agents (~/.agents)",
            recommended: true,
            detect_rel: &[".agents"],
            skill_rel: &[".agents", "skills", "miowire"],
            display_path: "~/.agents/skills/miowire",
        },
        SkillTargetSpec {
            id: "claude",
            label: "Claude Code",
            recommended: false,
            detect_rel: &[".claude"],
            skill_rel: &[".claude", "skills", "miowire"],
            display_path: "~/.claude/skills/miowire",
        },
        SkillTargetSpec {
            id: "codex",
            label: "OpenAI Codex",
            recommended: false,
            detect_rel: &[".codex"],
            skill_rel: &[".codex", "skills", "miowire"],
            display_path: "~/.codex/skills/miowire",
        },
        SkillTargetSpec {
            id: "cursor",
            label: "Cursor",
            recommended: false,
            detect_rel: &[".cursor"],
            skill_rel: &[".cursor", "skills", "miowire"],
            display_path: "~/.cursor/skills/miowire",
        },
        SkillTargetSpec {
            id: "windsurf",
            label: "Windsurf",
            recommended: false,
            detect_rel: &[".codeium", "windsurf"],
            skill_rel: &[".codeium", "windsurf", "skills", "miowire"],
            display_path: "~/.codeium/windsurf/skills/miowire",
        },
        SkillTargetSpec {
            id: "gemini",
            label: "Gemini CLI / Antigravity",
            recommended: false,
            detect_rel: &[".gemini"],
            skill_rel: &[".gemini", "skills", "miowire"],
            display_path: "~/.gemini/skills/miowire",
        },
    ]
}

fn join_rel(base: &Path, parts: &[&str]) -> PathBuf {
    let mut p = base.to_path_buf();
    for seg in parts {
        p.push(seg);
    }
    p
}

pub(super) fn inspect_all_skill_targets(home_override: Option<&Path>) -> Vec<SkillTargetStatus> {
    let base = home_override
        .map(Path::to_path_buf)
        .or_else(home_dir_path);

    skill_target_specs()
        .iter()
        .map(|spec| {
            let (detect_dir, dir) = match &base {
                Some(h) => (join_rel(h, spec.detect_rel), join_rel(h, spec.skill_rel)),
                None => (join_rel(Path::new("."), spec.detect_rel), join_rel(Path::new("."), spec.skill_rel)),
            };
            let detected = detect_dir.exists();
            let insp = inspect_skill_at(&dir);
            SkillTargetStatus {
                id: spec.id.to_owned(),
                label: spec.label.to_owned(),
                recommended: spec.recommended,
                detected,
                installed: insp.installed,
                current: insp.current,
                managed: insp.managed,
                state: insp.state.to_owned(),
                message: insp.message,
                display_path: spec.display_path.to_owned(),
                dir: insp.dir.to_string_lossy().into_owned(),
                file: insp.file.to_string_lossy().into_owned(),
            }
        })
        .collect()
}

pub(super) fn resolve_target_dir_by_id(target_id: &str, home_override: Option<&Path>) -> Result<(&'static SkillTargetSpec, PathBuf), String> {
    let spec = skill_target_specs()
        .iter()
        .find(|s| s.id == target_id)
        .ok_or_else(|| format!("未知 Skill 目标: {target_id}"))?;
    let base = home_override
        .map(Path::to_path_buf)
        .or_else(home_dir_path)
        .unwrap_or_else(|| PathBuf::from("."));
    Ok((spec, join_rel(&base, spec.skill_rel)))
}

pub(super) fn resolve_custom_skill_dir(base_dir: &str) -> Result<PathBuf, String> {
    let trimmed = base_dir.trim();
    if trimmed.is_empty() {
        return Err("自定义安装目录不能为空".to_owned());
    }
    let raw = PathBuf::from(trimmed);
    let already_miowire = raw
        .file_name()
        .and_then(|s| s.to_str())
        .map(|name| name.eq_ignore_ascii_case("miowire"))
        .unwrap_or(false);
    Ok(if already_miowire { raw } else { raw.join("miowire") })
}

pub(super) fn load_persisted_config() -> PersistedConfig {
    let path = config_file_path();
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(cfg) = serde_json::from_str::<PersistedConfig>(&raw) {
            return cfg;
        }
    }
    PersistedConfig { enabled: false }
}

pub(super) fn save_persisted_config(cfg: &PersistedConfig) -> Result<(), String> {
    let path = config_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| format!("保存配置失败: {e}"))
}

// ============================================================================
// Managed Skill Inspection & Atomic Install/Uninstall (4 States)
// ============================================================================

#[derive(Debug, Clone, PartialEq)]
pub(super) struct SkillInspection {
    pub(super) installed: bool,
    pub(super) current: bool,
    pub(super) managed: bool,
    pub(super) state: &'static str,
    pub(super) message: String,
    pub(super) dir: PathBuf,
    pub(super) file: PathBuf,
}

fn is_reparse_point(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return true;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
                return (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
            }
            #[cfg(not(windows))]
            false
        }
        Err(_) => false,
    }
}

pub(super) fn check_skill_target_safe(dir: &Path) -> Result<(), String> {
    if dir.exists() && is_reparse_point(dir) {
        return Err("Skill 目录是符号链接或重解析点，出于安全未修改。".to_owned());
    }
    for name in ["SKILL.md", SKILL_MARKER_FILE] {
        let p = dir.join(name);
        if p.exists() && is_reparse_point(&p) {
            return Err("Skill 文件是符号链接或重解析点，出于安全未修改。".to_owned());
        }
    }
    Ok(())
}

pub(super) fn inspect_skill_at(dir: &Path) -> SkillInspection {
    let file = dir.join("SKILL.md");
    let marker = dir.join(SKILL_MARKER_FILE);
    let expected_content = render_skill_markdown();

    let installed = file.exists();
    let current = installed
        && fs::read_to_string(&file)
            .map(|c| c == expected_content)
            .unwrap_or(false);
    let managed = marker.exists()
        && fs::read_to_string(&marker)
            .map(|m| m.trim() == SKILL_MARKER)
            .unwrap_or(false);

    let (state, message) = if !installed {
        ("not_installed", "Skill 尚未安装".to_owned())
    } else if current {
        ("current", "Skill 已安装，版本与当前程序一致".to_owned())
    } else if managed {
        ("outdated", "Skill 已安装，可更新至当前版本".to_owned())
    } else {
        (
            "unmanaged",
            "检测到同名 Skill 但并非由 MioWire 管理（未覆盖）".to_owned(),
        )
    };

    SkillInspection {
        installed,
        current,
        managed,
        state,
        message,
        dir: dir.to_path_buf(),
        file,
    }
}

pub(super) fn atomic_write_file(dest: &Path, content: &str) -> Result<(), String> {
    let suffix = random_hex(6);
    let file_name = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("skill");
    let tmp = dest.with_file_name(format!(".{file_name}.{suffix}.tmp"));
    fs::write(&tmp, content).map_err(|e| format!("写入临时文件失败: {e}"))?;
    if let Err(e) = fs::rename(&tmp, dest) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("写入 {} 失败: {e}", dest.display()));
    }
    Ok(())
}

pub(super) fn install_skill_at(dir: &Path) -> Result<SkillInspection, String> {
    check_skill_target_safe(dir)?;
    let state = inspect_skill_at(dir);
    if state.installed && !state.managed && !state.current {
        return Err(
            "同名 Skill 已存在且内容不同、未由 MioWire 管理；请先备份或移走该目录。".to_owned(),
        );
    }
    fs::create_dir_all(dir).map_err(|e| format!("创建 Skill 目录失败: {e}"))?;
    let content = render_skill_markdown();
    atomic_write_file(&dir.join("SKILL.md"), &content)?;
    atomic_write_file(&dir.join(SKILL_MARKER_FILE), SKILL_MARKER)?;
    Ok(inspect_skill_at(dir))
}

pub(super) fn uninstall_skill_at(dir: &Path) -> Result<SkillInspection, String> {
    check_skill_target_safe(dir)?;
    let state = inspect_skill_at(dir);
    if state.installed && !state.managed && !state.current {
        return Err("同名 Skill 未由 MioWire 管理，已拒绝删除。".to_owned());
    }
    let file = dir.join("SKILL.md");
    if file.exists() {
        fs::remove_file(&file).map_err(|e| format!("移除 SKILL.md 失败: {e}"))?;
    }
    let marker = dir.join(SKILL_MARKER_FILE);
    if marker.exists() {
        fs::remove_file(&marker).map_err(|e| format!("移除 Skill 标记文件失败: {e}"))?;
    }
    if dir.exists() {
        let is_empty = fs::read_dir(dir)
            .map(|mut entries| entries.next().is_none())
            .unwrap_or(false);
        if is_empty {
            let _ = fs::remove_dir(dir);
        }
    }
    Ok(inspect_skill_at(dir))
}


pub fn render_skill_markdown() -> String {
    r##"---
name: miowire
description: 通过 MioWire 本地 HTTP API 发现并操作当前电脑上的网络控流（管道、应用限速、Wirefilter 规则、连接诊断）、网络抓包（MITM 代理、重放、cURL 导出）与接口调试（集合、环境变量、QuickJS 脚本测试）。能力目录与参数规范由 API 动态发现，不在本 skill 中硬编码端口或全量参数清单。
---

# MioWire AI API

先确认 MioWire 的本地 AI HTTP API 已在“设置 → AI 代理访问 (Local API + Skill)”开启。默认在本机回环地址 `127.0.0.1` 的 `47320–47329` 端口范围内自动挑选可用端口（设置页显示实际端口），也可用环境变量 `MIOWIRE_AI_API_PORT` 指定固定端口。**不要硬编码端口，必须先探测 `/api/ai/health`。**

## 能力范围概览

- **全局控流、界面导航与偏好**：查看/启停流量引擎、切换全局直通与临时倒计时，即时切换三大模式/设置页/标签与 UI 布局（如侧边栏折叠、分栏方向），修改 LAN/DNS 绕过、安全阀、导入导出与重置配置。
- **管道与应用限速**：查询、增删改可复用弱网管道与进程/进程树规则（含子进程继承、阻断与目录通配）。
- **Wirefilter 规则与诊断**：通过 Wirefilter 表达式（与 Wireshark 常用别名）增删改排优先级，校验语法、查询活跃连接并追踪分层命中链路。
- **网络抓包、重写脚本与 HAR**：查询/启停抓包代理与录制、串联 Clash/v2rayN 二级代理、配置 QUIC 自动降级与透传白名单、管理 QuickJS 请求/响应重写脚本、导入导出 HAR 1.2、检索与分析流详情、重发请求与导出 cURL。
- **接口调试、环境与脚本**：管理目录树与目录公共脚本、全字段保存与从抓包/cURL/OpenAPI 导入接口、管理环境/全局/运行时变量与 Cookie、预校验 QuickJS 脚本语法、生成多语言请求代码并用内置 `quickjs-jit` 前/后置脚本执行与同步 UI 结果。

以上是能力范围概览，完整能力清单、参数 schema 与 DSL 参考均以 API 实时返回为准；调用前必须通过发现接口确认参数，不得猜测未提供的字段或接口。

## 服务发现（先确定地址与实例，再调用）

1. 若用户或设置页已给出当前地址，先校验该地址；若设置了 `MIOWIRE_AI_API_PORT`，优先请求该端口。否则探测 `http://127.0.0.1:47320/api/ai/health` 到 `http://127.0.0.1:47329/api/ai/health`。每次请求超时不超过 1 秒。
2. 仅接受 HTTP 200 且响应满足 `ok == true`、`data.service == "miowire"`、`data.api_version == "1"` 并包含非空 `data.instance_id` 的端口；连接被拒绝、非 JSON 或其他程序占用直接跳过。
3. 整个范围扫描后仍无可用实例时，请提示用户在 MioWire「设置 → AI 代理访问」中开启本地 AI HTTP API。后续执行均须锁定同一个 `instance_id` 并复用该地址；若连接中断需重新发现，不盲目重放写操作。

## 固定调用流程

1. `GET /api/ai/health`：确认服务健康与 `instance_id`。
2. `GET /api/ai/scope`：读取当前 MioWire 模式/页面、流控引擎与抓包代理状态及摘要计数。
3. `GET /api/ai/capabilities/recommend?intent=<关键词>`（或 `GET /api/ai/capabilities`）：按意图发现候选能力名称，不凭印象猜测能力名。
4. `GET /api/ai/capabilities/{name}`：读取参数 schema、默认值与示例；涉及表达式时同时查阅返回的 `dsl_reference` 或 `GET /api/ai/dsl`。
5. `POST /api/ai/invoke?mode=dryRun`：对写操作先做参数与前置条件预检（校验目标是否存在、表达式语法、Root CA 提示及 `dangerous` / `would_change` 影响）。
6. `POST /api/ai/invoke`：预检通过后再正式执行（传入同一个 `instance_id`）。界面会随操作实时刷新，最后可通过只读查询确认最新状态。

## 请求与响应格式

```json
POST /api/ai/invoke
Content-Type: application/json

{
  "instance_id": "从 /api/ai/health 获取的实例 ID",
  "capability": "从 API 发现的能力名",
  "arguments": {}
}
```

所有响应统一包裹在 `{ "ok": true|false, "request_id": "req_...", "data": ..., "error": { "code", "message", "details" } | null }` 中。

## 安全边界

- 修改或覆盖用户已有规则前，先调用 `scope` / 列表能力核对现网配置。
- 当 dryRun 或能力目录标明 `dangerous: true`（例如删除管道/应用/规则、清空全部抓包记录、`action: "block"` 阻断或全局关闭引擎）时，执行前先向用户确认意图与目标。
- 抓包 Root CA 证书安装必须由用户在抓包界面手动完成，API 不会静默安装；且抓包详情与导出 cURL 默认开启敏感凭证脱敏，仅可在“设置 → AI 代理访问”由用户手动开关。
- 除非用户明确要求对局域网或 DNS 限速，否则保持 `bypassLan` 与 `bypassDns` 开启。
"##
    .to_owned()
}
