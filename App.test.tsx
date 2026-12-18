import { expect, open, test } from "nsh/test";
import { AgentApi, CaptureProxy, SystemProbe, TrafficEngine } from "miowire-native";

async function switchModeViaDropdown(
  app: Awaited<ReturnType<typeof open>>,
  target: "抓包模式" | "流控模式" | "接口调试",
) {
  if (app.shows(target)) return;
  await app.press("label:切换工作模式");
  await app.waitFor(target);
  await app.press(target);
}

test("MioWire preserves scroll position on edits and supports bandwidth toggle + numeric presets", async () => {
  const app = await open("./App.tsx", {
    width: 1080,
    height: 730,
    clock: {},
  });

  // 1. Overview & unified sidebar bypass toggle
  await app.waitFor("下载速率 (↓)");
  await app.waitFor("上传速率 (↑)");
  await app.waitFor("永久授权 (免 UAC)");
  await app.waitFor("单次授权");
  await app.waitFor("豁免本机回环 (127.0.0.1)");
  expect(app.texts()).not.toContain("全局直通开关");
  await app.press("label:豁免本机回环");
  await app.press("label:豁免本机回环");
  expect(app.texts()).toContain("控流生效中");

  await app.press("label:暂停控流");
  await app.waitFor("控流已暂停");
  await app.press("label:恢复控流");
  await app.waitFor("控流生效中");

  // 2. Pipes: Create Pipe Modal -> Secondary Detail Page -> Scroll & Bandwidth Toggle Preservation -> Back
  await app.press("label:管道");
  await app.waitFor("下载限速");
  await app.press("text:3G 移动弱网");
  await app.waitFor("上下行带宽限速");

  // Scroll down inside PipeDetailView, then toggle Download & Upload limits and ensure scroll does NOT jump to top
  await app.scroll("id:pipe-detail-scroll", 120);
  const beforeScroll = app.layout("text:上下行带宽限速");
  expect(beforeScroll).not.toBeNull();

  await app.press("label:开关下载限速 (Inbound)");
  await app.waitFor("不限速");
  const afterToggleOff = app.layout("text:上下行带宽限速");
  expect(afterToggleOff).not.toBeNull();
  expect(Math.abs(afterToggleOff!.y - beforeScroll!.y)).toBeLessThan(4);

  // Toggle Download back ON, apply preset "5 MB/s", and type a custom cap cleanly
  await app.press("label:开关下载限速 (Inbound)");
  await app.waitFor("5 MB/s >> nth=0");
  await app.press("5 MB/s >> nth=0");
  expect(app.value("label:下载限速 (Inbound)数值")).toBe("5");

  await app.clear("label:下载限速 (Inbound)数值");
  await app.type("label:下载限速 (Inbound)数值", "12");
  await app.submit("label:下载限速 (Inbound)数值");
  expect(app.value("label:下载限速 (Inbound)数值")).toBe("12");

  // Fixed latency uses compact input + presets (no slider); loss rate keeps smooth slider drag
  await app.press("150ms");
  expect(app.value("label:固定延迟数值")).toBe("150");
  await app.drag("label:均匀丢包率", { x: 40 });
  const afterPreset = app.layout("text:上下行带宽限速");
  expect(afterPreset).not.toBeNull();
  expect(Math.abs(afterPreset!.y - beforeScroll!.y)).toBeLessThan(4);

  await app.press("label:返回列表");
  await app.waitFor("下载限速");

  // 3. Apps: Spacious Add App Modal (Process Search + Local File/Dir Browse) -> Detail Scroll Preservation -> Back
  await app.press("label:应用");
  await app.waitFor("添加应用 >> nth=0");
  await app.press("添加应用 >> nth=0");
  await app.waitFor("添加应用控流目标");
  expect(app.texts()).toContain("从运行中进程选择");
  await app.waitFor("label:刷新进程列表");

  await app.press("浏览本地文件 / 目录");
  await app.waitFor("选择程序文件 (.exe)");
  await app.waitFor("选择本地目录");
  await app.type("label:程序路径或通配符", "C:\\Tools\\demo.exe");
  await app.press("添加并配置");

  await app.waitFor("包含子进程");
  await app.scroll("id:app-detail-scroll", 260);
  const appBefore = app.layout("text:下载限速 (Inbound)");
  expect(appBefore).not.toBeNull();
  await app.press("label:开关上传限速 (Outbound)");
  await app.waitFor("不限速");
  const appAfter = app.layout("text:下载限速 (Inbound)");
  expect(appAfter).not.toBeNull();
  expect(Math.abs(appAfter!.y - appBefore!.y)).toBeLessThan(4);

  await app.press("label:返回列表");
  await app.waitFor("demo.exe");

  // 4. Rules: Create Rule -> Assigned Pipe (no inline params, jump & back) -> Dynamic Visual & Rust AST Expression -> Back
  await app.press("label:规则");
  await app.waitFor("新建规则 >> nth=0");
  await app.press("新建规则 >> nth=0");
  await app.waitFor("新建匹配规则");
  await app.press("创建并编辑");
  await app.waitFor("规则 #1 属性");
  await app.waitFor("前往编辑管道");
  expect(app.texts()).not.toContain("上下行带宽限速");
  await app.press("label:前往编辑管道");
  await app.waitFor("上下行带宽限速");
  await app.waitFor("返回规则 #1");
  await app.press("label:返回规则 #1");
  await app.waitFor("规则 #1 属性");

  // Dynamic Visual Multi-Condition Builder: apply scene template + edit row + duplicate row + live preview + add condition/subgroup
  await app.press("label:进程 + 端口");
  await app.waitFor("子条件组 #1");
  await app.waitFor("Wirefilter AST 校验通过 · 3 个匹配条件");
  await app.clear("label:进程名称 (app) 匹配值");
  await app.type("label:进程名称 (app) 匹配值", "msedge.exe");
  await app.waitFor('app == "msedge.exe" and (dst.port == 80 or dst.port == 443)');
  await app.press("label:复制条件 >> nth=0");
  await app.waitFor("Wirefilter AST 校验通过 · 4 个匹配条件");
  await app.press("label:添加条件");
  await app.press("label:添加条件组");
  await app.waitFor("子条件组 #2");

  // Switch to official Cloudflare Wirefilter Code mode -> validate AST, reject out-of-range port, bidirectional sync back
  await app.press("表达式代码 (Wirefilter)");
  await app.waitFor("label:过滤表达式代码");
  await app.clear("label:过滤表达式代码");
  await app.paste("label:过滤表达式代码", {
    text: "src.port > 1024 and (dst.port in {80 443 8000..9000} or not dst.ip in $lan)",
  });
  await app.waitFor("label:格式化");
  expect(app.texts().some((t) => t.includes("Wirefilter AST 校验通过 · 3 个匹配条件"))).toBe(true);

  await app.clear("label:过滤表达式代码");
  await app.type("label:过滤表达式代码", "dst.port == 99999");
  expect(app.texts().some((t) => t.includes("超出有效范围"))).toBe(true);

  await app.clear("label:过滤表达式代码");
  await app.paste("label:过滤表达式代码", {
    text: 'app == "chrome.exe" && (dst.port == 80 || dst.port == 443)',
  });
  await app.waitFor("label:转回可视化");
  await app.press("label:转回可视化");
  await app.waitFor("子条件组 #1");

  await app.press("label:返回列表");
  await app.waitFor("新建规则 #1");

  // 5. Connections: Apple Activity Monitor style sortable DataTable (By App + Sockets) & Pause/Resume
  await app.press("label:连接");
  await app.waitFor("按应用汇总");
  await app.waitFor("按连接明细");
  await app.waitFor("当前为非管理员模式且驱动未启动，暂无法读取单应用与单连接实时网速");
  await app.waitFor("永久授权 (免 UAC)");
  await app.waitFor("单次授权");
  await app.waitFor("控流策略");
  await app.waitFor("下载速率");
  await app.waitFor("上传速率");
  await app.waitFor("连接数");
  // Clicking column header text itself sorts without needing the tiny chevron
  await app.press("控流策略");
  await app.press("下载速率");
  await app.waitFor("暂停列表");
  await app.press("暂停列表");
  await app.waitFor("恢复刷新");
  await app.press("恢复刷新");
  await app.waitFor("暂停列表");
  await app.press("按连接明细");
  await app.waitFor("协议");
  await app.waitFor("目标地址");
  await app.waitFor("命中策略");
  await app.press("按应用汇总");

  // 6. Settings: 4 Category Tabs (General / Engine / AI & Skill / Data) + Bilingual Switching
  await app.press("label:设置");
  await app.waitFor("通用与外观");
  await app.waitFor("外观与桌面材质");
  await app.press("label:紫色");
  await app.press("深色");
  await app.press("浅色");
  await app.press("label:蓝色");

  await app.press("引擎与安全阀");
  await app.waitFor("特权分离与 WinDivert 2.2 驱动");
  await app.waitFor("豁免本机回环 (127.0.0.1)");
  await app.press("label:设置豁免本机回环");
  await app.press("label:设置豁免本机回环");
  await app.waitFor("WinDivert 2.2 官方 EV 签名驱动校验");
  await app.waitFor("EV 签名已验证 (2.2.2)");
  await app.press("停止驱动引擎");
  await app.waitFor("驱动已停止");
  await app.press("启动驱动引擎");
  await app.waitFor("控流生效中");

  await app.press("AI 代理与 Skill");
  await app.waitFor("AI 代理访问 (Local API + Skill)");
  await app.waitFor("启用本地 AI HTTP API 服务");
  await app.waitFor("查看请求历史");
  await app.waitFor("复制地址");
  await app.waitFor("MioWire AI Skill（薄 Skill · 动态发现）");
  await app.waitFor("通用 Agent (~/.agents)");
  await app.waitFor("首选");
  await app.waitFor("自定义目录");
  await app.waitFor("Claude Code");
  await app.waitFor("OpenAI Codex");
  await app.waitFor("Cursor");
  await app.waitFor("Windsurf");
  await app.waitFor("Gemini CLI / Antigravity");
  await app.waitFor("复制 MD");
  await app.waitFor("重新检测");
  await app.press("label:查看 API 请求历史");
  await app.waitFor("暂无 API 请求记录");
  await app.press("label:关闭对话框");

  await app.press("数据与诊断");
  await app.waitFor("导出配置 JSON");
  await app.waitFor("从剪贴板导入配置");
  await app.waitFor("重置默认偏好");

  // Language switcher + English tabs verification
  await app.press("通用与外观");
  await app.waitFor("软件更新");
  await app.waitFor("GhProxy 镜像加速");
  await app.waitFor("GitHub 官方直连");
  await app.waitFor("检查更新");
  await app.press("GitHub 官方直连");
  await app.press("GhProxy 镜像加速");
  await app.waitFor("关闭主窗口时最小化到系统托盘");
  await app.press("label:关闭时最小化到托盘");
  await app.press("label:关闭时最小化到托盘");
  await app.press("English");
  await app.waitFor("Appearance & Material");
  await app.waitFor("Overview");
  await app.waitFor("Engine");
  await app.waitFor("AI & Skill");
  await app.waitFor("Data & Info");
  await app.press("AI & Skill");
  await app.waitFor("AI Agent Access (Local API + Skill)");
  await app.press("label:查看 API 请求历史");
  await app.waitFor("No API requests yet");
  await app.press("label:关闭对话框");

  await app.press("General");
  await app.press("简体中文");
  await app.waitFor("外观与桌面材质");

  // Verify syncable vs locals.json Storage split (headless or supported hosts)
  try {
    await app.waitUntil(
      () => Boolean(app.storage()["miowire.state.v1"]) && Boolean(app.storage()["miowire.locals.v1"]),
      { timeout: 2500 },
    );
    const persisted = JSON.parse(app.storage()["miowire.state.v1"]!) as {
      version: number;
      preferences: Record<string, unknown>;
      pipes: Array<{ name: string }>;
      apps: Array<{ name: string }>;
      rules: Array<{ name: string }>;
    };
    expect(persisted.version).toBe(1);
    expect(persisted.preferences.language).toBe("zh-CN");
    expect("sidebarCollapsed" in persisted.preferences).toBe(false);
    expect("windowBackdrop" in persisted.preferences).toBe(false);
    expect("minimizeToTray" in persisted.preferences).toBe(false);
    expect("updateMirror" in persisted.preferences).toBe(false);
    expect(persisted.pipes.length).toBeGreaterThanOrEqual(5);
    expect(persisted.apps.some((a) => a.name === "demo.exe")).toBe(true);
    expect(persisted.rules.some((r) => r.name === "新建规则 #1")).toBe(true);

    const locals = JSON.parse(app.storage()["miowire.locals.v1"]!) as {
      version: number;
      lastAppMode: string;
      lastShapingTab: string;
      sidebarCollapsed: boolean;
      updateMirror: string;
      captureUi: { splitAxis: string };
    };
    expect(locals.version).toBe(1);
    expect(locals.lastAppMode).toBe("shaping");
    expect(locals.sidebarCollapsed).toBe(false);
    expect(locals.updateMirror).toBe("ghproxy");
    expect(locals.captureUi.splitAxis).toBe("horizontal");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("UNSUPPORTED") && !msg.includes("not supported")) {
      throw err;
    }
  }

  // 7. AI Agent Local HTTP API (discovery + dryRun + live UI sync + call history, ephemeral no persist)
  let apiCfg: ReturnType<typeof AgentApi.startEphemeral> | null = null;
  try {
    apiCfg = AgentApi.startEphemeral();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("not available in the test file under --target")) {
      throw err;
    }
  }

  if (apiCfg) {
    expect(apiCfg.ok).toBe(true);
    expect(apiCfg.status.running).toBe(true);
    const apiPort = apiCfg.status.boundPort;
    const instanceId = apiCfg.status.instanceId;
    expect(apiPort).toBeGreaterThan(0);
    expect(instanceId.length).toBe(16);

    const apiCall = async (method: string, path: string, body?: Record<string, unknown>) => {
      const raw = await AgentApi.localHttpCall(
        apiPort,
        method,
        path,
        body ? JSON.stringify(body) : "",
      );
      return JSON.parse(raw) as {
        status: number;
        request_id: string;
        body: { ok: boolean; data: Record<string, unknown>; error: Record<string, unknown> | null };
      };
    };

    try {
      // Service discovery & live scope
      const health = await apiCall("GET", "/api/ai/health");
      expect(health.status).toBe(200);
      expect(health.body.ok).toBe(true);
      expect(health.body.data.service).toBe("miowire");
      expect(health.body.data.instance_id).toBe(instanceId);

      const scope = await apiCall("GET", "/api/ai/scope");
      expect(scope.status).toBe(200);
      expect((scope.body.data.counts as { pipes: number }).pipes).toBeGreaterThanOrEqual(1);

      // Capability recommendation (Chinese intent) + detail + Wirefilter DSL ref
      const rec = await apiCall("GET", "/api/ai/capabilities/recommend?intent=%E9%99%90%E9%80%9F");
      expect(rec.status).toBe(200);
      const recCaps = rec.body.data.capabilities as Array<{ name: string }>;
      expect(recCaps.some((c) => c.name === "create_pipe")).toBe(true);

      const ruleCap = await apiCall("GET", "/api/ai/capabilities/create_rule");
      expect(ruleCap.status).toBe(200);
      expect(ruleCap.body.data.dsl_reference).toBeTruthy();

      // Dry-run validates without mutating live Pipe list
      await app.press("label:管道");
      await app.waitFor("新建管道");
      const dryRunRes = await apiCall("POST", "/api/ai/invoke?mode=dryRun", {
        instance_id: instanceId,
        capability: "create_pipe",
        arguments: { name: "AI 弱网测试", down_mbps: 2, latency_ms: 120 },
      });
      expect(dryRunRes.status).toBe(200);
      expect(dryRunRes.body.data.valid).toBe(true);
      expect(app.texts().some((t) => t.includes("AI 弱网测试"))).toBe(false);

      // Real-time Pipe list + Pipe detail refresh
      const createdPipeRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "create_pipe",
        arguments: {
          name: "AI 弱网测试",
          down_mbps: 2,
          up_mbps: 1,
          latency_ms: 120,
          jitter_ms: 10,
          loss_pct: 1,
        },
      });
      expect(createdPipeRes.status).toBe(200);
      await app.waitFor("AI 弱网测试");

      await app.press("AI 弱网测试");
      await app.waitFor("管道基本属性");
      const updatedPipeRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "update_pipe",
        arguments: { pipe_name: "AI 弱网测试", latency_ms: 250 },
      });
      expect(updatedPipeRes.status).toBe(200);
      for (let i = 0; i < 40; i++) {
        if (app.value("label:固定延迟数值") === "250") break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(app.value("label:固定延迟数值")).toBe("250");

      // Real-time App list refresh
      await app.press("label:应用");
      await app.waitFor("添加应用 >> nth=0");
      const addedAppRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "add_app",
        arguments: { name: "aria2c.exe", pipe_name: "AI 弱网测试" },
      });
      expect(addedAppRes.status).toBe(200);
      await app.waitFor("aria2c.exe");

      // Real-time Rule list refresh
      await app.press("label:规则");
      await app.waitFor("新建规则 >> nth=0");
      const createdRuleRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "create_rule",
        arguments: {
          name: "AI 限速规则",
          expression: 'app == "aria2c.exe" and dst.port == 443',
          pipe_name: "AI 弱网测试",
        },
      });
      expect(createdRuleRes.status).toBe(200);
      await app.waitFor("AI 限速规则");

      // Clean up AI-created items via API
      expect(
        (
          await apiCall("POST", "/api/ai/invoke", {
            instance_id: instanceId,
            capability: "delete_rule",
            arguments: { name: "AI 限速规则" },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await apiCall("POST", "/api/ai/invoke", {
            instance_id: instanceId,
            capability: "delete_app",
            arguments: { name: "aria2c.exe" },
          })
        ).status,
      ).toBe(200);
      await app.press("label:管道");
      expect(
        (
          await apiCall("POST", "/api/ai/invoke", {
            instance_id: instanceId,
            capability: "delete_pipe",
            arguments: { pipe_name: "AI 弱网测试" },
          })
        ).status,
      ).toBe(200);

      // Capture AI capabilities + default credential redaction + toggle in Settings -> AI
      CaptureProxy.clearFlows();
      const aiSampleHar = JSON.stringify({
        log: {
          version: "1.2",
          entries: [
            {
              startedDateTime: "2026-12-15T12:00:00.000Z",
              time: 33,
              request: {
                method: "POST",
                url: "https://capture-ai.example.com/v1/login?token=qs_secret_777&ok=1",
                httpVersion: "HTTP/2.0",
                headers: [
                  { name: "Authorization", value: "Bearer secret_jwt_token_999" },
                  { name: "Cookie", value: "session_id=super_secret_cookie_888" },
                  { name: "Content-Type", value: "application/json" },
                ],
                postData: {
                  mimeType: "application/json",
                  text: '{"username":"alice"}',
                },
              },
              response: {
                status: 502,
                httpVersion: "HTTP/2.0",
                headers: [
                  { name: "Content-Type", value: "application/json" },
                  { name: "Set-Cookie", value: "sid=resp_secret_cookie_555; HttpOnly" },
                ],
                content: {
                  mimeType: "application/json",
                  text: '{"error":"bad_gateway"}',
                },
              },
              timings: { connect: 5, ssl: 8, wait: 15, receive: 5 },
            },
          ],
        },
      });
      expect(CaptureProxy.importHar(aiSampleHar).ok).toBe(true);

      const scopeWithCap = await apiCall("GET", "/api/ai/scope");
      expect(scopeWithCap.status).toBe(200);
      expect((scopeWithCap.body.data.counts as { capture_flows: number }).capture_flows).toBe(1);
      expect((scopeWithCap.body.data.capture as { credentials_redacted: boolean }).credentials_redacted).toBe(true);

      const capRec = await apiCall("GET", "/api/ai/capabilities/recommend?intent=%E6%8A%93%E5%8C%85");
      expect(capRec.status).toBe(200);
      const capRecList = capRec.body.data.capabilities as Array<{ name: string }>;
      expect(capRecList.some((c) => c.name === "list_capture_flows" || c.name === "get_capture_status")).toBe(true);

      const capStatusRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "get_capture_status",
        arguments: {},
      });
      expect(capStatusRes.status).toBe(200);
      expect(capStatusRes.body.data.credentials_redacted).toBe(true);

      const flowsRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "list_capture_flows",
        arguments: { host: "capture-ai.example.com", only_errors: true },
      });
      expect(flowsRes.status).toBe(200);
      const listedFlows = flowsRes.body.data.flows as Array<{ id: number }>;
      expect(listedFlows.length).toBe(1);
      const capturedFlowId = listedFlows[0].id;

      const redactedDetailRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "get_capture_flow_detail",
        arguments: { flow_id: capturedFlowId },
      });
      expect(redactedDetailRes.status).toBe(200);
      expect(redactedDetailRes.body.data.redacted).toBe(true);
      const redactedDetailJson = JSON.stringify(redactedDetailRes.body.data);
      expect(redactedDetailJson).not.toContain("secret_jwt_token_999");
      expect(redactedDetailJson).not.toContain("super_secret_cookie_888");
      expect(redactedDetailJson).not.toContain("resp_secret_cookie_555");
      expect(redactedDetailJson).not.toContain("qs_secret_777");
      expect(redactedDetailJson).toContain("Bearer [REDACTED]");

      const redactedCurlRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "export_capture_curl",
        arguments: { flow_id: capturedFlowId },
      });
      expect(redactedCurlRes.status).toBe(200);
      expect(redactedCurlRes.body.data.redacted).toBe(true);
      const curlStr = String(redactedCurlRes.body.data.curl ?? "");
      expect(curlStr).not.toContain("secret_jwt_token_999");
      expect(curlStr).not.toContain("super_secret_cookie_888");
      expect(curlStr).not.toContain("qs_secret_777");

      // Verify Settings -> AI redaction toggle & recorded API requests live in ApiHistoryDialog
      await app.press("label:设置");
      await app.press("AI 代理与 Skill");
      await app.waitFor("label:切换抓包凭证自动脱敏");
      await app.press("label:切换抓包凭证自动脱敏");
      await new Promise((r) => setTimeout(r, 80));

      const unredactedDetailRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "get_capture_flow_detail",
        arguments: { flow_id: capturedFlowId },
      });
      expect(unredactedDetailRes.status).toBe(200);
      expect(unredactedDetailRes.body.data.redacted).toBe(false);
      expect(JSON.stringify(unredactedDetailRes.body.data)).toContain("Bearer secret_jwt_token_999");

      await app.press("label:切换抓包凭证自动脱敏");
      await new Promise((r) => setTimeout(r, 80));
      const reRedactedDetailRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "get_capture_flow_detail",
        arguments: { flow_id: capturedFlowId },
      });
      expect(reRedactedDetailRes.status).toBe(200);
      expect(reRedactedDetailRes.body.data.redacted).toBe(true);
      expect(JSON.stringify(reRedactedDetailRes.body.data)).not.toContain("secret_jwt_token_999");

      const clearDryRes = await apiCall("POST", "/api/ai/invoke?mode=dryRun", {
        instance_id: instanceId,
        capability: "clear_capture_flows",
        arguments: { all: true },
      });
      expect(clearDryRes.status).toBe(200);
      expect(clearDryRes.body.data.dangerous).toBe(true);

      const clearExecRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "clear_capture_flows",
        arguments: { all: true },
      });
      expect(clearExecRes.status).toBe(200);
      expect(clearExecRes.body.data.remaining_flows).toBe(0);

      await app.waitFor("label:查看 API 请求历史");
      await app.press("label:查看 API 请求历史");
      await app.waitFor("单条详情上限 16 KB");
      await app.waitFor("create_pipe");
      await app.waitFor("update_pipe");
      await app.waitFor("HTTP 200");
      await app.waitFor("响应详情");
      await app.waitFor("请求详情");
      await app.press("label:关闭对话框");

      // Headless-only: verify native tiered sampling, ETW pause gate, and WinDivert binary + signature detection
      SystemProbe.setTelemetryActive(false);
      SystemProbe.setTelemetryActive(true);
      const minimalSample = await SystemProbe.sampleNetworkTiered("minimal");
      expect(minimalSample.connections.length).toBe(0);
      expect(minimalSample.rawProcesses.length).toBe(0);

      const drvStatus = TrafficEngine.getStatus();
      expect(drvStatus.driverFilesPresent).toBe(true);
      expect(drvStatus.driverSignatureValid).toBe(true);
      expect(drvStatus.daemonAvailable).toBe(true);
    } finally {
      CaptureProxy.clearFlows();
      AgentApi.stopEphemeral();
      AgentApi.clearHistory();
    }
  }
  // Verify page transitions with computed runtime decoupling
  await app.press("label:概览");
  await app.waitFor("下载速率 (↓)");
  await app.press("label:应用");
  await app.waitFor("demo.exe");
  await app.press("label:连接");
  await app.waitFor("按应用汇总");

  // Verify MyDouyin-style dropdown mode switcher (Shaping <-> Capture) + CapturePage workbench + Settings Capture tab
  await switchModeViaDropdown(app, "抓包模式");
  await app.waitFor("暂无抓包记录，点击左下角「开启抓包」即可开始监听");
  await app.waitFor("label:开启抓包");
  await app.press("label:CA 证书管理");
  await app.waitFor("MioWire Root CA 证书向导");
  await app.press("label:关闭对话框");

  await app.press("label:抓包代理与上游设置");
  await app.waitFor("抓包代理与二级上游配置");
  await app.waitFor("扫描本机代理端口");
  await app.waitFor("强制 QUIC 降级（抓包时屏蔽 UDP 443）");
  await app.press("label:抓包设置强制 QUIC 降级");
  await app.press("label:抓包设置强制 QUIC 降级");
  await app.press("label:关闭对话框");

  if (typeof CaptureProxy !== "undefined") {
    try {
      const capStart = await CaptureProxy.startProxy(
        JSON.stringify({
          port: 0,
          systemProxy: false,
          decryptHttps: true,
          stripAltSvc: true,
          upstreamMode: "direct",
        }),
      );
      expect(capStart.ok).toBe(true);
      expect(capStart.status.running).toBe(true);
      expect(capStart.status.port).toBeGreaterThan(0);

      // Verify Capture UI v2 workbench with sample HAR 1.2 session (no real OS side effects)
      const sampleHar = JSON.stringify({
        log: {
          version: "1.2",
          entries: [
            {
              startedDateTime: "2026-12-14T12:00:00.000Z",
              time: 42,
              request: {
                method: "POST",
                url: "https://api.example.com/v2/profile?include=roles&lang=zh",
                httpVersion: "HTTP/2.0",
                headers: [
                  { name: "Content-Type", value: "application/json" },
                  { name: "Cookie", value: "session=tok_991; theme=dark" },
                ],
                postData: {
                  mimeType: "application/json",
                  text: '{"user":"alice","active":true}',
                },
              },
              response: {
                status: 200,
                httpVersion: "HTTP/2.0",
                headers: [
                  { name: "Content-Type", value: "application/json; charset=utf-8" },
                  { name: "Set-Cookie", value: "csrf=abc123; Path=/; HttpOnly" },
                ],
                content: {
                  mimeType: "application/json",
                  text: '{"ok":true,"profile":{"id":42,"plan":"pro","tags":["fast","dev"]}}',
                },
              },
              timings: { connect: 8, ssl: 12, wait: 18, receive: 4 },
            },
            {
              startedDateTime: "2026-12-14T12:00:01.000Z",
              time: 19,
              request: {
                method: "GET",
                url: "https://cdn.example.com/assets/app.html",
                httpVersion: "h3",
                headers: [{ name: "Accept", value: "text/html" }],
              },
              response: {
                status: 200,
                httpVersion: "h3",
                headers: [{ name: "Content-Type", value: "text/html" }],
                content: {
                  mimeType: "text/html",
                  text: "<!doctype html><html><body><h1>MioWire Capture v2</h1></body></html>",
                },
              },
              timings: { connect: 4, ssl: 6, wait: 7, receive: 2 },
            },
            {
              startedDateTime: "2026-12-14T12:00:02.000Z",
              time: 11,
              request: {
                method: "DELETE",
                url: "https://api.example.com/v2/session",
                httpVersion: "HTTP/1.1",
                headers: [],
              },
              response: {
                status: 404,
                httpVersion: "HTTP/1.1",
                headers: [{ name: "Content-Type", value: "application/json" }],
                content: {
                  mimeType: "application/json",
                  text: '{"error":"not_found"}',
                },
              },
              timings: { connect: 2, ssl: 3, wait: 5, receive: 1 },
            },
          ],
        },
      });
      const imp = CaptureProxy.importHar(sampleHar);
      expect(imp.ok).toBe(true);

      await app.waitFor("api.example.com/v2/session");
      await app.waitFor("显示 3 / 共 3 条");

      // Select a row -> floating inspector drawer opens on default Response view, then Request / Edit & Repeat / Close
      await app.press("api.example.com/v2/profile?include=roles&lang=zh");
      await app.waitFor("label:重发");
      await app.waitFor("label:编辑重发");
      expect(app.texts().some((txt) => txt.includes("plan"))).toBe(true);
      await app.press("id:capture-tab-request");
      await app.waitFor("Params(2)");
      await app.waitFor("Cookies(2)");

      // Open Edit & Repeat modal and cancel cleanly (returns to floating drawer)
      await app.press("label:编辑重发");
      await app.waitFor("编辑并重发请求");
      await app.press("取消");
      await app.waitFor("label:关闭详情");
      await app.press("label:关闭详情");
      await app.waitUntil(() => !app.texts().includes("双栏对比"));

      // Toggle Domain Tree view via icon button, then restore Sequence
      await app.press("label:域名树");
      await app.waitFor("text:https://api.example.com");
      await app.press("label:时间流");
      await app.waitFor("api.example.com/v2/session");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("not available in the test file under --target")) {
        throw err;
      }
    } finally {
      try {
        CaptureProxy.clearFlows();
        CaptureProxy.stopProxy();
      } catch {
        // Ignore under --target windows where native runs inside host process
      }
    }
  }

  await app.press("label:设置");
  await app.waitFor("抓包与证书");
  await app.press("抓包与证书");
  await app.waitFor("MioWire Root CA 证书向导");
  await app.waitFor("强制 QUIC 降级（抓包时屏蔽 UDP 443）");
  await app.press("label:强制 QUIC 降级");
  await app.press("label:强制 QUIC 降级");
  await app.press("通用与外观");

  await switchModeViaDropdown(app, "流控模式");
  await app.waitFor("按应用汇总");
}, 90_000);

test("Capture UI v3 workbench interactive & visual QA", async () => {
  const sampleHar = JSON.stringify({
    log: {
      version: "1.2",
      entries: [
        {
          startedDateTime: "2026-12-14T12:00:00.000Z",
          time: 42,
          request: {
            method: "POST",
            url: "https://api.example.com/v2/profile?include=roles&lang=zh-CN",
            httpVersion: "HTTP/2.0",
            headers: [
              { name: "Content-Type", value: "application/json" },
              { name: "Cookie", value: "session=tok_991; theme=dark" },
              { name: "User-Agent", value: "MioWireClient/0.1" },
            ],
            postData: {
              mimeType: "application/json",
              text: '{"user":"alice","active":true,"tier":"pro"}',
            },
          },
          response: {
            status: 200,
            httpVersion: "HTTP/2.0",
            headers: [
              { name: "Content-Type", value: "application/json; charset=utf-8" },
              { name: "Set-Cookie", value: "csrf=abc123; Path=/; HttpOnly" },
              { name: "Cache-Control", value: "no-store" },
            ],
            content: {
              mimeType: "application/json",
              text: '{"ok":true,"profile":{"id":42,"plan":"pro","region":"ap-east","tags":["fast","dev","mitm"]},"quota":{"used":128,"limit":5000}}',
            },
          },
          timings: { connect: 8, ssl: 12, wait: 18, receive: 4 },
        },
        {
          startedDateTime: "2026-12-14T12:00:01.000Z",
          time: 19,
          request: {
            method: "GET",
            url: "https://cdn.example.com/assets/app.html",
            httpVersion: "h3",
            headers: [{ name: "Accept", value: "text/html" }],
          },
          response: {
            status: 200,
            httpVersion: "h3",
            headers: [{ name: "Content-Type", value: "text/html" }],
            content: {
              mimeType: "text/html",
              text: "<!doctype html><html><body><h1>MioWire Capture v2</h1></body></html>",
            },
          },
          timings: { connect: 4, ssl: 6, wait: 7, receive: 2 },
        },
        {
          startedDateTime: "2026-12-14T12:00:02.000Z",
          time: 11,
          request: {
            method: "DELETE",
            url: "https://api.example.com/v2/session",
            httpVersion: "HTTP/1.1",
            headers: [],
          },
          response: {
            status: 404,
            httpVersion: "HTTP/1.1",
            headers: [{ name: "Content-Type", value: "application/json" }],
            content: {
              mimeType: "application/json",
              text: '{"error":"not_found"}',
            },
          },
          timings: { connect: 2, ssl: 3, wait: 5, receive: 1 },
        },
        {
          startedDateTime: "2026-12-14T12:00:03.000Z",
          time: 85,
          request: {
            method: "PUT",
            url: "https://auth.example.org/oauth/token",
            httpVersion: "HTTP/2.0",
            headers: [{ name: "Content-Type", value: "application/json" }],
            postData: { mimeType: "application/json", text: '{"grant":"refresh"}' },
          },
          response: {
            status: 401,
            httpVersion: "HTTP/2.0",
            headers: [{ name: "Content-Type", value: "application/json" }],
            content: {
              mimeType: "application/json",
              text: '{"error":"token_expired","retryAfter":30}',
            },
          },
          timings: { connect: 10, ssl: 20, wait: 50, receive: 5 },
        },
      ],
    },
  });

  const app = await open("./App.tsx", {
    width: 1280,
    height: 820,
    colorScheme: "light",
  });

  const snap = async (filename: string) => {
    try {
      await new Promise((r) => setTimeout(r, 200));
      await app.screenshot(filename);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        !msg.includes("UNSUPPORTED") &&
        !msg.includes("not supported") &&
        !msg.includes("headless") &&
        !msg.includes("needs a real platform")
      ) {
        console.log("screenshot_capture_info:", msg);
      }
    }
  };

  try {
    await switchModeViaDropdown(app, "抓包模式");
    await app.waitFor("暂无抓包记录，点击左下角「开启抓包」即可开始监听");
    await app.waitFor("label:开启抓包");
    await snap("_qa_capture_v5_empty_light.png");

    // Import HAR via real UI menu & dialog
    await app.press("label:HAR 导入导出");
    await app.waitFor("导入 HAR…");
    await app.press("导入 HAR…");
    await app.waitFor("导入 HAR 1.2 会话");
    await app.paste("label:导入 HAR 1.2 会话", { text: sampleHar });
    await app.press("导入记录");

    await app.waitFor("显示 4 / 共 4 条");
    await app.waitFor("按域名筛选");
    await snap("_qa_capture_v5_table_light.png");

    // 0. Verify unified sidebar collapse/expand across BOTH Capture and Shaping modes
    await app.press("label:收起侧边栏");
    await app.waitFor("label:展开侧边栏");
    await app.press("label:展开侧边栏");
    await app.waitFor("按域名筛选");

    await switchModeViaDropdown(app, "流控模式");
    await app.waitFor("下载速率 (↓)");
    await app.press("label:收起侧边栏");
    await app.waitFor("label:展开侧边栏");
    await app.press("label:管道");
    await app.waitFor("下载限速");
    await app.press("label:展开侧边栏");
    await app.press("label:概览");
    await switchModeViaDropdown(app, "抓包模式");
    await app.waitFor("显示 4 / 共 4 条");

    // 1. Category chip filtering (4xx·5xx -> 2 matches, restore All -> 4 matches)
    await app.press("4xx·5xx");
    await app.waitFor("显示 2 / 共 4 条");
    await app.press("全部");
    await app.waitFor("显示 4 / 共 4 条");

    // 2. Structured search query (status:404 -> 1 match, clear -> 4 matches)
    await app.type("label:抓包搜索过滤", "status:404");
    await app.waitFor("显示 1 / 共 4 条");
    await app.clear("label:抓包搜索过滤");
    await app.waitFor("显示 4 / 共 4 条");

    // 3. Body full-text search toggle & search (token_expired -> 1 match, reset)
    await app.press("label:同时搜索请求与响应正文");
    await app.type("label:抓包搜索过滤", "token_expired");
    await app.waitFor("显示 1 / 共 4 条");
    await app.waitFor("auth.example.org/oauth/token");
    await app.clear("label:抓包搜索过滤");
    await app.press("label:同时搜索请求与响应正文");
    await app.waitFor("显示 4 / 共 4 条");

    // 4. Select row -> verify Floating Inspector Drawer (Response default -> Request -> Split View -> Overview & Timing -> Stepping -> Wide -> Edit/Repeat)
    await app.waitFor("126 B");
    await new Promise((r) => setTimeout(r, 400));
    await app.press("126 B");
    await app.waitFor("↓ 126 B · 42ms");
    expect(app.texts().some((txt) => txt.includes("quota"))).toBe(true);
    await snap("_qa_capture_v5_drawer_light.png");

    await app.press("id:capture-tab-request");
    await app.waitFor("Params(2)");
    await app.waitFor("Cookies(2)");

    await app.press("id:capture-tab-split");
    await app.waitFor("Params(2)");
    await app.waitFor("Cookies(1)");

    await app.press("id:capture-tab-overview");
    await app.waitFor("DNS / TCP Connect");

    await app.press("id:capture-tab-response");
    await app.waitFor("↓ 126 B · 42ms");

    await app.press("label:上一条记录");
    await app.waitFor("cdn.example.com/assets/app.html");
    await app.press("label:下一条记录");
    await app.waitFor("↓ 126 B · 42ms");

    await app.press("label:切换详情宽度");
    await app.press("label:切换详情宽度");

    await app.press("label:编辑重发");
    await app.waitFor("编辑并重发请求");
    await app.press("取消");

    await app.press("label:关闭详情");
    await app.waitUntil(() => !app.texts().includes("双栏对比"));

    // 5. CA & Upstream modal roundtrip via icon-only toolbar buttons
    await app.press("label:CA 证书管理");
    await app.waitFor("MioWire Root CA 证书向导");
    await app.press("label:关闭对话框");

    await app.press("label:抓包代理与上游设置");
    await app.waitFor("抓包代理与二级上游配置");
    await app.press("label:关闭对话框");

    // 6. Dark theme Floating Drawer + Collapsed Rail Visual QA
    await app.press("label:设置");
    await app.waitFor("外观与桌面材质");
    await app.press("深色");
    await app.press("label:流量流");
    await app.waitFor("显示 4 / 共 4 条");
    await app.waitFor("126 B");
    await new Promise((r) => setTimeout(r, 400));

    await app.press("126 B");
    await app.waitFor("↓ 126 B · 42ms");
    await snap("_qa_capture_v5_drawer_dark.png");
    await app.press("label:关闭详情");
    await app.waitUntil(() => !app.texts().includes("双栏对比"));

    await app.press("label:收起侧边栏");
    await app.waitFor("label:展开侧边栏");
    await snap("_qa_capture_v5_collapsed_dark.png");

    await app.press("label:展开侧边栏");
    await app.waitFor("按域名筛选");
    await app.press("label:设置");
    await app.press("浅色");
    await app.press("label:流量流");

    await app.press("label:清空");
    await switchModeViaDropdown(app, "流控模式");
    await app.press("label:概览");
  } finally {
    // Best-effort cleanup in headless if test failed early
    try {
      CaptureProxy.clearFlows();
    } catch {
      // Ignore under --target windows
    }
  }
}, 180_000);

test("Reopen restores last active mode, shaping tab, and sidebar collapse from locals.json", async () => {
  let app: Awaited<ReturnType<typeof open>> | null = null;
  try {
    app = await open("./App.tsx", {
      width: 1120,
      height: 760,
      storage: {
        "miowire.locals.v1": JSON.stringify({
          version: 1,
          savedAt: Date.now(),
          lastAppMode: "capture",
          lastShapingTab: "rules",
          sidebarCollapsed: true,
          sidebarWidth: 268,
          apiSidebarWidth: 320,
          windowBackdrop: "mica",
          minimizeToTray: true,
          updateMirror: "official",
          captureUi: {
            splitAxis: "vertical",
            viewMode: "tree",
            inspectorMode: "tabs",
            searchBody: true,
            inspectorSize: 480,
          },
        }),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("UNSUPPORTED") || msg.includes("not supported")) {
      return;
    }
    throw err;
  }

  await app.waitFor("暂无抓包记录，点击左下角「开启抓包」即可开始监听");
  await app.waitFor("label:开启抓包");
  await app.waitFor("label:展开侧边栏");

  // Collapsed sidebar width should be 56px; expanding restores persisted sidebarWidth (268px)
  expect(Math.round(app.layout("id:app-sidebar-pane")!.width)).toBe(56);
  await app.press("label:展开侧边栏");
  await app.waitUntil(() => Math.abs((app.layout("id:app-sidebar-pane")?.width ?? 0) - 268) <= 2);

  await switchModeViaDropdown(app, "流控模式");
  await app.waitFor("新建规则 >> nth=0");
  await app.waitUntil(() => Math.abs((app.layout("id:app-sidebar-pane")?.width ?? 0) - 268) <= 2);

  // API Lab restores its own wider persisted apiSidebarWidth (320px)
  await switchModeViaDropdown(app, "接口调试");
  await app.waitUntil(() => Math.abs((app.layout("id:app-sidebar-pane")?.width ?? 0) - 320) <= 2);
});

test("API Lab workbench: cURL/OpenAPI import, env variables, quickjs-jit scripts, Capture handoff & AI API", async () => {
  const app = await open("./App.tsx", {
    width: 1280,
    height: 820,
    colorScheme: "light",
    platform: "windows",
  });

  await switchModeViaDropdown(app, "接口调试");
  await app.waitFor("按 Ctrl + Enter 发送请求");
  await app.waitFor("集合");
  await app.waitFor("同步到抓包流");

  // 1. Import cURL command + OpenAPI 3.x spec into sidebar tree
  await app.press("id:api-import-btn");
  await app.waitFor("导入接口 (cURL / OpenAPI / Postman)");
  await app.clear("label:导入接口内容输入框");
  await app.paste("label:导入接口内容输入框", {
    text: 'curl -X POST "https://demo.example.com/v1/echo/:user_id?lang=zh" -H "X-Client: MioWire" -d \'{"hello":"world"}\'',
  });
  await app.press("label:确认导入接口");
  await app.waitFor("/v1/echo/:user_id");
  await app.waitFor("路径参数 (Path Params)");
  await app.waitFor("user_id");

  // 1b. Command Palette (Ctrl+K) + Declarative Assertions + 10s Undo Delete
  await app.press("id:api-palette-btn");
  await app.waitFor("快速命令面板 (Ctrl+K)");
  await app.press("label:关闭对话框");

  await app.press("label:请求 断言");
  await app.waitFor("声明式断言（无需编写 JS，收到响应后实时判定）");
  await app.press("label:添加声明式断言");
  await app.press("label:请求 Params");

  // Top Tab Right-Click Menu (Reqable style) + Unsaved Close Confirm Guard
  await app.rightClick("label:/^\\/v1\\/echo\\/:user_id$/");
  await app.waitFor("强制关闭");
  expect(app.texts()).toContain("复制新建");
  expect(app.texts()).toContain("强制关闭其他");
  expect(app.texts()).toContain("关闭所有");
  await app.press("复制新建");
  await app.waitFor("label:关闭标签 /v1/echo/:user_id 副本");
  await app.press("label:关闭标签 /v1/echo/:user_id 副本");
  await app.waitFor("未保存的请求修改");
  await app.press("强制关闭");
  await app.waitUntil(() => !app.texts().includes("未保存的请求修改"));

  await app.press("label:删除接口 查询与变量演示");
  await app.waitFor("label:撤销删除");
  await app.press("label:撤销删除");
  await app.waitFor("查询与变量演示");

  // Nested Subfolder creation + Drag-and-drop into subfolder + Reqable Save tree-picker
  await app.press("label:在 快速体验示例 下新建子目录");
  await app.waitFor("label:新子目录名称输入框");
  await app.clear("label:新子目录名称输入框");
  await app.type("label:新子目录名称输入框", "用户鉴权子目录");
  await app.press("label:确认新建子目录");
  await app.waitFor("用户鉴权子目录");

  const dragSrc = app.layout("label:打开接口 查询与变量演示");
  const dragDst = app.layout("label:折叠或展开目录 用户鉴权子目录");
  expect(dragSrc).not.toBeNull();
  expect(dragDst).not.toBeNull();
  const dragDy = Math.round(dragDst!.y + dragDst!.height / 2 - (dragSrc!.y + dragSrc!.height / 2));
  await app.drag("label:打开接口 查询与变量演示", { x: 0, y: dragDy });
  await app.press("label:打开接口 查询与变量演示");
  await app.waitFor("快速体验示例 / 用户鉴权子目录");

  await app.press("id:api-new-tab-btn");
  await app.waitFor("请求尚未开始");
  await app.press("id:api-save-btn");
  await app.waitFor("保存到接口集合");
  await app.waitFor("根目录（顶层未分组）");
  await app.press("label:选择目录 用户鉴权子目录");
  await app.press("label:在此新建目录");
  await app.waitFor("label:新建目录名称输入框");
  await app.type("label:新建目录名称输入框", "子模块");
  await app.press("label:确认新建目录");
  await app.waitFor("子模块");
  await app.press("label:确认保存接口");
  await app.waitFor("快速体验示例 / 用户鉴权子目录 / 子模块");

  await app.press("id:api-import-btn");
  await app.waitFor("导入接口 (cURL / OpenAPI / Postman)");
  await app.press("OpenAPI 3.x");
  await app.clear("label:导入接口内容输入框");
  await app.paste("label:导入接口内容输入框", {
    text: JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Demo Spec", version: "1.0" },
      servers: [{ url: "http://127.0.0.1:47320" }],
      paths: {
        "/api/ai/health": {
          get: {
            tags: ["Health"],
            summary: "AI Health",
          },
        },
      },
    }),
  });
  await app.press("label:确认导入接口");
  await app.waitFor("Health");
  await app.waitFor("AI Health");

  // 2. Environment, Matrix, Runtime Vars & Cookie dialog + CodeGen dialog
  await app.press("id:api-env-btn");
  await app.waitFor("环境变量与 Cookie 管理");
  await app.press("矩阵对比");
  await app.waitFor("本地开发 · httpbin");
  await app.press("运行时 (0)");
  await app.waitFor("暂无会话级运行时变量；通过断言提取或脚本 ctx.env.set 写入的值会存放在这里，避免污染静态环境配置。");
  await app.press("Cookie (0)");
  await app.waitFor("自动携带与保存 Set-Cookie");
  await app.press("环境变量 (Env)");
  await app.press("label:关闭对话框");

  await app.press("id:api-codegen-btn");
  await app.waitFor("生成请求代码");
  await app.press("Python");
  await app.press("Rust");
  await app.press("label:关闭对话框");

  // 3. Bidirectional Capture <-> API Lab roundtrip (when CaptureProxy native API is mounted)
  let capAvailable = false;
  try {
    CaptureProxy.clearFlows();
    capAvailable = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("not available in the test file under --target")) {
      throw err;
    }
  }

  if (capAvailable) {
    try {
      await switchModeViaDropdown(app, "抓包模式");
      await app.waitFor("暂无抓包记录，点击左下角「开启抓包」即可开始监听");

      const handoffHar = JSON.stringify({
        log: {
          version: "1.2",
          entries: [
            {
              startedDateTime: "2026-12-15T13:00:00.000Z",
              time: 21,
              request: {
                method: "POST",
                url: "https://handoff.example.com/v1/check?env=staging",
                httpVersion: "HTTP/2.0",
                headers: [{ name: "Content-Type", value: "application/json" }],
                postData: { mimeType: "application/json", text: '{"ping":true}' },
              },
              response: {
                status: 200,
                httpVersion: "HTTP/2.0",
                headers: [{ name: "Content-Type", value: "application/json" }],
                content: { mimeType: "application/json", text: '{"pong":true}' },
              },
              timings: { connect: 3, ssl: 5, wait: 10, receive: 3 },
            },
          ],
        },
      });
      expect(CaptureProxy.importHar(handoffHar).ok).toBe(true);
      await app.waitFor("handoff.example.com/v1/check?env=staging");
      await app.press("handoff.example.com/v1/check?env=staging");
      await app.waitFor("id:capture-inspector-to-api");
      await app.press("id:capture-inspector-to-api");

      await app.waitFor("返回抓包");
      await app.waitFor("text:https://handoff.example.com/v1/check?env=staging");
      await app.press("返回抓包");
      await app.waitFor("handoff.example.com/v1/check?env=staging");
      await app.press("label:关闭详情");
      await app.waitUntil(() => !app.texts().includes("双栏对比"));
    } finally {
      CaptureProxy.clearFlows();
    }
  }

  // 4. AI Local API Phase 2 (list_api_collections, save_api_request, run_api_request with quickjs-jit)
  let apiCfg: ReturnType<typeof AgentApi.startEphemeral> | null = null;
  try {
    apiCfg = AgentApi.startEphemeral();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("not available in the test file under --target")) {
      throw err;
    }
  }

  if (apiCfg) {
    const apiPort = apiCfg.status.boundPort;
    const instanceId = apiCfg.status.instanceId;
    const apiCall = async (method: string, path: string, body?: Record<string, unknown>) => {
      const raw = await AgentApi.localHttpCall(
        apiPort,
        method,
        path,
        body ? JSON.stringify(body) : "",
      );
      return JSON.parse(raw) as {
        status: number;
        body: { ok: boolean; data: Record<string, unknown>; error: Record<string, unknown> | null };
      };
    };

    try {
      const rec = await apiCall("GET", "/api/ai/capabilities/recommend?intent=%E6%8E%A5%E5%8F%A3");
      expect(rec.status).toBe(200);
      const recCaps = rec.body.data.capabilities as Array<{ name: string }>;
      expect(recCaps.some((c) => c.name === "run_api_request")).toBe(true);

      const savedRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "save_api_request",
        arguments: {
          name: "AI 健康检查",
          folder_name: "AI 自测集",
          method: "GET",
          url: `http://127.0.0.1:${apiPort}/api/ai/health`,
        },
      });
      expect(savedRes.status).toBe(200);

      const listRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "list_api_collections",
        arguments: {},
      });
      expect(listRes.status).toBe(200);
      const savedRequests = listRes.body.data.requests as Array<{ name: string }>;
      expect(savedRequests.some((r) => r.name === "AI 健康检查")).toBe(true);

      const runRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "run_api_request",
        arguments: {
          method: "GET",
          url: `http://127.0.0.1:${apiPort}/api/ai/health`,
          pre_script: 'ctx.request.headers.set("X-Test-Sig", ctx.crypto.sha256("miowire"));',
          post_script:
            'const body = ctx.response.json(); ctx.env.set("svc_name", body.data.service); ctx.test("status 200", () => ctx.expect(ctx.response.status).toBe(200)); ctx.test("service miowire", () => ctx.expect(body.data.service).toBe("miowire"));',
        },
      });
      expect(runRes.status).toBe(200);
      expect(runRes.body.data.status).toBe(200);
      const assertions = runRes.body.data.assertions as Array<{ name: string; passed: boolean }>;
      expect(assertions.length).toBe(2);
      expect(assertions.every((a) => a.passed)).toBe(true);
      const envUpdates = runRes.body.data.envUpdates as Array<{ key: string; value?: string | null }>;
      expect(envUpdates.find((u) => u.key === "svc_name")?.value).toBe("miowire");

      // Send via live UI against local AI health endpoint -> verify Tree view & Wire view
      await switchModeViaDropdown(app, "接口调试");
      await app.press("id:api-import-btn");
      await app.waitFor("导入接口 (cURL / OpenAPI / Postman)");
      await app.clear("label:导入接口内容输入框");
      await app.paste("label:导入接口内容输入框", {
        text: `curl -X GET "http://127.0.0.1:${apiPort}/api/ai/health" -H "Authorization: Bearer super_secret_999"`,
      });
      await app.press("label:确认导入接口");
      await app.waitFor("/api/ai/health");
      await app.press("label:请求 断言");
      await app.press("label:添加声明式断言");
      await app.press("label:发送请求");
      await app.waitUntil(() => app.texts().some((s) => s.includes("200 OK")), { timeout: 6000 });
      await app.waitFor("断言 1/1");
      await app.press("Tree");
      await app.waitFor("右键或点击右侧操作可复制 JSONPath、一键添加断言或提取变量");
      await app.press("Pretty");
      await app.press("实际请求");
      await app.waitFor("••••••");
      await app.press("耗时");
      await app.waitFor("服务端处理 (TTFB)");

      // History segmented fixed-width + bottom clear bar & effortless Settings return round-trip
      const segBefore = app.layout("label:分段选择 >> nth=0");
      await app.press("历史 (2)");
      await app.waitFor("清空历史");
      const segAfter = app.layout("label:分段选择 >> nth=0");
      expect(Math.abs(segAfter!.width - segBefore!.width)).toBeLessThan(1);
      await app.press("集合");

      await app.press("label:设置");
      await app.waitFor("返回接口调试");
      await app.press("返回接口调试");
      await app.waitFor("200 OK");
      await app.press("label:设置");
      await app.waitFor("通用与外观");
      await app.press("label:设置");
      await app.waitFor("200 OK");

      // Live folder inherited preScript + async/await ctx.fetch + jwtSign/jwtVerify E2E execution against local AI server
      await app.rightClick("label:折叠或展开目录 AI 自测集");
      await app.waitFor("目录公共脚本…");
      await app.press("目录公共脚本…");
      await app.waitFor("前置公共脚本");
      await app.clear("label:目录前置公共脚本编辑器");
      await app.paste("label:目录前置公共脚本编辑器", {
        text: 'ctx.request.headers.set("X-Folder-Hook", "inherited-ok");',
      });
      await app.press("label:完成");
      await app.waitUntil(() => app.texts().includes("fx"));

      await app.press("label:打开接口 AI 健康检查");
      await app.press("label:请求 脚本");
      await app.waitFor("继承 1 目录脚本");
      await app.clear("label:接口调试前置脚本编辑器");
      await app.paste("label:接口调试前置脚本编辑器", {
        text: `await ctx.sleep(5);\nconst pre = await ctx.fetch("http://127.0.0.1:${apiPort}/api/ai/health");\nconst tok = ctx.crypto.jwtSign({ svc: pre.json().data.service, id: ctx.mock.uuid() }, "k123");\nconst v = ctx.crypto.jwtVerify(tok, "k123");\nctx.request.headers.set("X-Async-Fetch", String(v.valid) + ":" + v.payload.svc);`,
      });
      await app.press("label:发送请求");
      await app.waitUntil(() => app.texts().some((s) => s.includes("200 OK")), { timeout: 6000 });
      await app.press("实际请求");
      await app.waitUntil(
        () =>
          app.texts().some((s) => s.includes("inherited-ok")) &&
          app.texts().some((s) => s.includes("true:miowire")),
        { timeout: 4000 },
      );

      // 4b. Live AI API -> UI synchronization across preferences, navigation, engine, capture scripts/HAR, env, folder & open tabs
      const sidebarHideRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "update_preferences",
        arguments: { sidebarCollapsed: true },
      });
      expect(sidebarHideRes.status).toBe(200);
      await app.waitFor("label:展开侧边栏");

      const sidebarShowRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "update_preferences",
        arguments: { sidebarCollapsed: false },
      });
      expect(sidebarShowRes.status).toBe(200);
      await app.waitFor("label:收起侧边栏");

      const navOverviewRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "navigate_ui",
        arguments: { mode: "shaping", shaping_tab: "overview" },
      });
      expect(navOverviewRes.status).toBe(200);
      await app.waitFor("引擎态势概览");

      const bypassOnRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "set_engine_state",
        arguments: { global_bypass: true },
      });
      expect(bypassOnRes.status).toBe(200);
      await app.waitFor("已暂停未限速");

      const bypassOffRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "set_engine_state",
        arguments: { global_bypass: false, engine_running: true },
      });
      expect(bypassOffRes.status).toBe(200);

      // QuickJS syntax check + dryRun rejection + capture script live dialog sync
      const badScriptCheck = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "validate_js_script",
        arguments: { kind: "capture", code: "function broken( {" },
      });
      expect(badScriptCheck.status).toBe(200);
      expect((badScriptCheck.body.data as { valid: boolean }).valid).toBe(false);

      const dryRunBadCaptureScript = await apiCall("POST", "/api/ai/invoke?mode=dryRun", {
        instance_id: instanceId,
        capability: "manage_capture_scripts",
        arguments: {
          action: "add",
          name: "坏语法测试",
          url_pattern: "*127.0.0.1*",
          code: "function broken( {",
        },
      });
      expect(dryRunBadCaptureScript.status).toBe(400);

      const addCapScriptRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "manage_capture_scripts",
        arguments: {
          action: "add",
          name: "AI 动态注入头",
          url_pattern: "*127.0.0.1*",
          phase: "onRequest",
          code: 'function onRequest(ctx) { ctx.request.headers.set("X-AI-Cap", "1"); }',
          open_dialog_in_ui: true,
          switch_ui: true,
        },
      });
      expect(addCapScriptRes.status).toBe(200);
      const addedRuleId = (addCapScriptRes.body.data as { rule_id: string }).rule_id;
      await app.waitFor("抓包流量重写与本地 Mock 脚本");
      await app.waitFor("AI 动态注入头");
      await app.press("label:关闭对话框");

      const delCapScriptRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "manage_capture_scripts",
        arguments: { action: "delete", rule_id: addedRuleId },
      });
      expect(delCapScriptRes.status).toBe(200);

      // HAR import -> UI flow list sync -> HAR export roundtrip
      const sampleHar = JSON.stringify({
        log: {
          version: "1.2",
          entries: [
            {
              startedDateTime: "2026-01-01T00:00:00.000Z",
              time: 12,
              request: {
                method: "GET",
                url: "https://example.com/ai-har-sync-check",
                httpVersion: "HTTP/1.1",
                headers: [{ name: "Accept", value: "application/json" }],
                queryString: [],
                headersSize: -1,
                bodySize: 0,
              },
              response: {
                status: 200,
                statusText: "OK",
                httpVersion: "HTTP/1.1",
                headers: [{ name: "Content-Type", value: "application/json" }],
                content: { size: 11, mimeType: "application/json", text: '{"ok":true}' },
                redirectURL: "",
                headersSize: -1,
                bodySize: 11,
              },
            },
          ],
        },
      });
      const harImportRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "import_export_capture_har",
        arguments: { action: "import", har_json: sampleHar, switch_ui: true },
      });
      expect(harImportRes.status).toBe(200);
      await app.waitFor("example.com");

      const harExportRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "import_export_capture_har",
        arguments: { action: "export", limit: 10 },
      });
      expect(harExportRes.status).toBe(200);
      expect((harExportRes.body.data as { har_json: string }).har_json).toContain("ai-har-sync-check");

      // API Env + Folder + live open-tab save & run sync + codegen
      const prevEnvId = (listRes.body.data as { active_env_id: string | null }).active_env_id;
      const upsertEnvRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "manage_api_environment",
        arguments: {
          action: "upsert_env",
          name: "AI 预发环境",
          variables: { base_url: `http://127.0.0.1:${apiPort}` },
        },
      });
      expect(upsertEnvRes.status).toBe(200);
      const aiEnvId = (upsertEnvRes.body.data as { env_id: string }).env_id;

      const folderCreateRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "manage_api_folder",
        arguments: { action: "create", name: "AI 自动化目录", open_in_ui: true },
      });
      expect(folderCreateRes.status).toBe(200);
      const aiFolderId = (folderCreateRes.body.data as { folder_id: string }).folder_id;
      await app.waitFor("AI 预发环境");
      await app.waitFor("AI 自动化目录");

      const folderScriptRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "manage_api_folder",
        arguments: {
          action: "update_scripts",
          folder_id: aiFolderId,
          pre_script: 'ctx.request.headers.set("X-AI-Folder", "1");',
        },
      });
      expect(folderScriptRes.status).toBe(200);

      // Update ALREADY-OPEN saved tab without open_in_ui -> URL input & assertions update immediately
      const savedReqId = (savedRes.body.data as { saved_id: string }).saved_id;
      const openHealthTabRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "navigate_ui",
        arguments: { mode: "api", api_request_id: savedReqId },
      });
      expect(openHealthTabRes.status).toBe(200);
      await app.waitUntil(() => Boolean(app.value("id:api-url-input")?.includes("/api/ai/health")));

      const liveUpdateReqRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "save_api_request",
        arguments: {
          request_id: savedReqId,
          url: `http://127.0.0.1:${apiPort}/api/ai/health?live_sync=1`,
          assertions: [{ name: "状态码为 200", target: "status", op: "eq", expected: "200" }],
          open_in_ui: false,
        },
      });
      expect(liveUpdateReqRes.status).toBe(200);
      await app.waitUntil(() => Boolean(app.value("id:api-url-input")?.includes("live_sync=1")));

      // Run saved request via API (open_in_ui: false) -> open UI tab updates with 200 OK & assertions
      const headlessSyncRun = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "run_api_request",
        arguments: { request_id: savedReqId, open_in_ui: false },
      });
      expect(headlessSyncRun.status).toBe(200);
      const headlessAssertions = headlessSyncRun.body.data.assertions as Array<{ name: string; passed: boolean }>;
      expect(headlessAssertions.some((a) => a.name === "状态码为 200" && a.passed)).toBe(true);
      await app.waitUntil(() => app.texts().some((s) => s.includes("200 OK")), { timeout: 6000 });
      await app.waitFor("断言 1/1");

      const codegenRes = await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "generate_api_code",
        arguments: { request_id: savedReqId, target: "python" },
      });
      expect(codegenRes.status).toBe(200);
      expect((codegenRes.body.data as { code: string }).code).toContain("requests.");

      // Cleanup synthetic folder/env so section 5 sees clean workspace
      await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "manage_api_folder",
        arguments: { action: "delete", folder_id: aiFolderId },
      });
      await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "manage_api_environment",
        arguments: { action: "set_active", env_id: prevEnvId },
      });
      await apiCall("POST", "/api/ai/invoke", {
        instance_id: instanceId,
        capability: "manage_api_environment",
        arguments: { action: "delete_env", env_id: aiEnvId },
      });
    } finally {
      AgentApi.stopEphemeral();
      AgentApi.clearHistory();
      CaptureProxy.clearFlows();
    }
  }

  // 5. IDE Code Editor, Folder Script Inheritance Dialog & Capture MITM Scripts UI (runs in both headless & --target windows)
  await switchModeViaDropdown(app, "接口调试");
  await app.press("label:打开接口 查询与变量演示");

  // IDE JSON Body Editor: live JSON error, template-safe format, Find & Replace
  await app.press("label:请求 Body");
  await app.press("JSON");
  await app.waitFor("JSON 语法正常 · 注释/变量就绪");
  await app.clear("label:请求体编辑器");
  await app.paste("label:请求体编辑器", { text: '{"broken": ' });
  await app.waitFor("label:语法错误第 1 行");

  await app.clear("label:请求体编辑器");
  await app.paste("label:请求体编辑器", {
    text: '// demo comment\n{"id":"{{$uuid}}","port":{{port}}}',
  });
  await app.waitFor("1 个未定义变量（发包保留原文）");
      await app.press("label:格式化 JSON 请求体");
  const formattedJson = app.value("label:请求体编辑器");
  expect(formattedJson).toContain("{{port}}");
  expect(formattedJson).toContain('"id": "{{$uuid}}"');

  await app.press("label:打开编辑器查找");
  await app.waitFor("label:编辑器查找输入框");
  await app.type("label:编辑器查找输入框", "uuid");
  await app.press("label:展开或收起替换");
  await app.waitFor("label:编辑器替换输入框");
  await app.press("label:关闭编辑器查找");
  await app.press("none");

  // Folder inherited preScript UI + JS QuickJS live diagnostics + formatter
  await app.rightClick("label:折叠或展开目录 快速体验示例");
  await app.waitFor("目录公共脚本…");
  await app.press("目录公共脚本…");
  await app.waitFor("前置公共脚本");
  await app.clear("label:目录前置公共脚本编辑器");
  await app.paste("label:目录前置公共脚本编辑器", {
    text: 'ctx.request.headers.set("X-Folder-Hook", "inherited-ok");',
  });
  await app.waitFor("QuickJS 语法正常 · 智能补全");
  await app.press("label:完成");
  await app.waitUntil(() => app.texts().includes("fx"));

  await app.press("label:打开接口 查询与变量演示");
  await app.press("label:请求 脚本");
  await app.waitFor("继承 1 目录脚本");
  await app.clear("label:接口调试前置脚本编辑器");
  await app.paste("label:接口调试前置脚本编辑器", { text: "function broken( {" });
  await app.waitFor("label:语法错误第 1 行");

  await app.clear("label:接口调试前置脚本编辑器");
  await app.paste("label:接口调试前置脚本编辑器", {
    text: 'await ctx.sleep(5);\nconst tok = ctx.crypto.jwtSign({ svc: "miowire", id: ctx.mock.uuid() }, "k123");\nctx.request.headers.set("X-Demo-Jwt", tok);',
  });
  await app.waitFor("QuickJS 语法正常 · 智能补全");
  await app.press("label:格式化脚本代码");

  // Capture Mode CaptureScriptsDialog & Dark Mode Visual QA snapshots
  await switchModeViaDropdown(app, "抓包模式");
  await app.press("id:capture-scripts-btn");
  await app.waitFor("抓包流量重写与本地 Mock 脚本");
  await app.press("本地 Mock JSON");
  await app.waitFor("QuickJS 语法正常 · 智能补全");
  await app.press("label:关闭对话框");

  await app.press("label:设置");
  await app.press("深色");
  await app.press("label:设置");
  await app.press("id:capture-scripts-btn");
  await app.waitFor("抓包流量重写与本地 Mock 脚本");
  await app.press("label:删除抓包规则 本地 Mock JSON");
  await app.press("label:关闭对话框");

  await switchModeViaDropdown(app, "接口调试");
  await app.press("label:请求 脚本");
  await app.press("label:设置");
  await app.press("浅色");
  await app.press("label:设置");
}, 120_000);
