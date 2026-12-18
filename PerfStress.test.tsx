import { expect, open, test } from "nsh/test";
import { buildJsonTreeRows, stripJsonCommentsAndTrailingCommas } from "./src/store/apiJsonTools";
import {
  analyzeLargeTextProfile,
  computeJsonTemplateDiagnostics,
  computeTemplateDecorations,
} from "./src/store/editorIntelliSense";

async function switchModeViaDropdown(
  app: Awaited<ReturnType<typeof open>>,
  target: "抓包模式" | "流控模式" | "接口调试",
) {
  if (app.shows(target)) return;
  await app.press("label:切换工作模式");
  await app.waitFor(target);
  await app.press(target);
}

test("JS hot-path stress benchmark: multi-MB JSON, stripComments, templates, and nested JSON tree", () => {
  const items2Mb: Array<{ id: number; name: string; token: string; tags: string[] }> = [];
  for (let i = 0; i < 16000; i += 1) {
    items2Mb.push({
      id: i,
      name: `service-endpoint-item-${i}`,
      token: i % 32 === 0 ? "{{apiToken}}" : `tok_${i}_abcdef123456`,
      tags: ["http2", "quic", "edge"],
    });
  }
  const json2Mb = JSON.stringify({ meta: { total: items2Mb.length }, items: items2Mb }, null, 2);
  expect(json2Mb.length).toBeGreaterThan(1_800_000);

  const t0 = Date.now();
  const prof2Mb = analyzeLargeTextProfile(json2Mb);
  const tProf2Mb = Date.now() - t0;
  expect(prof2Mb.isLargeDiagnostics).toBe(true);
  expect(prof2Mb.isLargeHighlight).toBe(true);
  expect(prof2Mb.hasUltraLongLine).toBe(false);
  expect(tProf2Mb).toBeLessThan(20);

  const t1 = Date.now();
  expect(computeJsonTemplateDiagnostics(json2Mb, { apiToken: "ok" }, {})).toEqual([]);
  const tDiag2Mb = Date.now() - t1;
  expect(tDiag2Mb).toBeLessThan(20);

  const t2 = Date.now();
  expect(computeTemplateDecorations(json2Mb, { apiToken: "ok" }, {})).toEqual([]);
  const tDec2Mb = Date.now() - t2;
  expect(tDec2Mb).toBeLessThan(20);

  const minifiedRow = JSON.stringify(items2Mb.slice(0, 5000));
  expect(minifiedRow.length).toBeGreaterThan(400_000);
  const t3 = Date.now();
  const profMin = analyzeLargeTextProfile(minifiedRow);
  const tMin = Date.now() - t3;
  expect(profMin.hasUltraLongLine).toBe(true);
  expect(tMin).toBeLessThan(20);

  const json95Kb = JSON.stringify({ ok: true, rows: items2Mb.slice(0, 520) }, null, 2);
  expect(json95Kb.length).toBeLessThan(128 * 1024);
  const t4 = Date.now();
  expect(computeJsonTemplateDiagnostics(json95Kb, { apiToken: "ok" }, {})).toEqual([]);
  const tDiag95 = Date.now() - t4;
  expect(tDiag95).toBeLessThan(180);

  const templatedJson = `// header comment\n{\n  "env": "{{envName}}",\n  "items": ${JSON.stringify(items2Mb.slice(0, 500), null, 2)},\n}`;
  expect(templatedJson.length).toBeLessThan(128 * 1024);
  const t5 = Date.now();
  expect(
    computeJsonTemplateDiagnostics(templatedJson, { envName: "staging", apiToken: "ok" }, {}),
  ).toEqual([]);
  const tDiagTpl = Date.now() - t5;
  expect(tDiagTpl).toBeLessThan(200);

  // Strip comments/trailing commas fast-path & single-pass span builder
  const tStripPlainStart = Date.now();
  expect(stripJsonCommentsAndTrailingCommas(json2Mb)).toBe(json2Mb);
  const tStripPlain = Date.now() - tStripPlainStart;
  expect(tStripPlain).toBeLessThan(80);

  const tStripTplStart = Date.now();
  const stripped = stripJsonCommentsAndTrailingCommas(templatedJson);
  const tStripTpl = Date.now() - tStripTplStart;
  expect(stripped.startsWith("\n")).toBe(true);
  expect(JSON.parse(stripped.replace("{{envName}}", "ok")).env).toBe("ok");
  expect(tStripTpl).toBeLessThan(80);

  const nestedTree = {
    meta: { count: 2000, payloadPreview: "A".repeat(120_000) },
    nodes: items2Mb.slice(0, 2200),
  };
  const t6 = Date.now();
  const treeResult = buildJsonTreeRows(nestedTree, new Set(), "");
  const tTree = Date.now() - t6;
  expect(treeResult.rows.length).toBe(1200);
  expect(treeResult.totalTruncated).toBe(true);
  const blobRow = treeResult.rows.find((r) => r.keyLabel === "payloadPreview");
  expect(blobRow).toBeDefined();
  expect(blobRow!.summary.length).toBeLessThan(300);
  expect(blobRow!.rawValue).toBe(nestedTree.meta.payloadPreview);
  expect(tTree).toBeLessThan(80);

  console.log(
    `[PERF_JS] diag2Mb=${tDiag2Mb}ms minLineO1=${tMin}ms plain95Kb=${tDiag95}ms sanitized92Kb=${tDiagTpl}ms strip2Mb=${tStripPlain}ms stripComments=${tStripTpl}ms jsonTree1200=${tTree}ms`,
  );
});

test("UI stress (API Lab): 1.2MB Body, CodeGen, 200KB Pre/Post JS, 300KB Docs, 200-row Bulk KV, 1.5MB Import & 10KB URL", async () => {
  const app = await open("./App.tsx", {
    width: 1180,
    height: 760,
    platform: "windows",
  });

  await switchModeViaDropdown(app, "接口调试");
  await app.press("label:打开接口 查询与变量演示");

  // 1. 1.2 MB JSON Request Body + ApiCodeGenDialog
  await app.press("label:请求 Body");
  await app.press("JSON");
  await app.waitFor("JSON 语法正常 · 注释/变量就绪");

  const bodyEntries: Array<{ id: number; name: string; active: boolean; payload: string }> = [];
  for (let i = 0; i < 9500; i += 1) {
    bodyEntries.push({
      id: i,
      name: `perf-row-${i}`,
      active: i % 2 === 0,
      payload: `miowire-stress-chunk-${i}-0123456789abcdef`,
    });
  }
  const bigJsonBody = JSON.stringify({ batch: bodyEntries }, null, 2);
  expect(bigJsonBody.length).toBeGreaterThan(1_150_000);

  const tBodyStart = Date.now();
  await app.clear("label:请求体编辑器");
  await app.paste("label:请求体编辑器", { text: bigJsonBody });
  await app.waitUntil(() => app.texts().some((s) => s.includes("大文本模式")));
  await app.type("label:请求体编辑器", "/*ok*/");
  const tBodyMs = Date.now() - tBodyStart;

  const tCodeGenStart = Date.now();
  await app.press("id:api-codegen-btn");
  await app.waitFor("复制代码");
  expect(app.value("label:生成的请求代码")).toContain("预览已截断");
  await app.press("JS Fetch");
  await app.press("Python");
  await app.press("关闭");
  const tCodeGenMs = Date.now() - tCodeGenStart;

  await app.press("none");

  // 2. 200 KB Pre-script + 200 KB Post-script (ApiRequestPane + Folder public scripts)
  await app.press("label:请求 脚本");
  await app.waitFor("label:接口调试前置脚本编辑器");
  const bigJs = Array.from({ length: 3200 }, (_, i) => `// line ${i}: payload chunk\nconst v_${i} = ${i};`).join("\n");
  expect(bigJs.length).toBeGreaterThan(150_000);

  const tScriptsStart = Date.now();
  await app.clear("label:接口调试前置脚本编辑器");
  await app.paste("label:接口调试前置脚本编辑器", { text: bigJs });
  await app.waitUntil(() => app.texts().some((s) => s.includes("大文本模式")));
  await app.type("label:接口调试前置脚本编辑器", "\n// ok");
  await app.press("后置断言");
  await app.waitFor("label:接口调试后置断言编辑器");
  await app.paste("label:接口调试后置断言编辑器", { text: bigJs });
  await app.type("label:接口调试后置断言编辑器", "\n// ok2");
  const tScriptsMs = Date.now() - tScriptsStart;

  // Clear script & test Folder public script dialog
  await app.clear("label:接口调试后置断言编辑器");
  await app.press("前置脚本");
  await app.clear("label:接口调试前置脚本编辑器");

  const tFolderStart = Date.now();
  await app.rightClick("label:折叠或展开目录 快速体验示例");
  await app.waitFor("目录公共脚本…");
  await app.press("目录公共脚本…");
  await app.waitFor("label:目录前置公共脚本编辑器");
  await app.paste("label:目录前置公共脚本编辑器", { text: bigJs });
  await app.type("label:目录前置公共脚本编辑器", "\n// folder-ok");
  await app.clear("label:目录前置公共脚本编辑器");
  await app.press("label:完成");
  const tFolderScriptMs = Date.now() - tFolderStart;

  // 3. 300 KB Markdown Docs
  await app.press("label:请求 文档");
  await app.waitFor("label:接口文档备注编辑器");
  const bigMd = `# 大文档测试\n\n${"- 接口字段说明与性能基准条目 0123456789abcdef\n".repeat(9500)}`;
  expect(bigMd.length).toBeGreaterThan(280_000);

  const tDocsStart = Date.now();
  await app.paste("label:接口文档备注编辑器", { text: bigMd });
  await app.type("label:接口文档备注编辑器", "\nDone.");
  await app.clear("label:接口文档备注编辑器");
  const tDocsMs = Date.now() - tDocsStart;

  // 4. ApiKvGrid Bulk Edit (200 rows -> debounce + switch back to table)
  await app.press("id:api-new-tab-btn");
  await app.waitFor("请求尚未开始");
  await app.press("label:请求 Params");
  const bulkLines = Array.from({ length: 200 }, (_, i) => `k_${i}: value_item_${i}_0123456789 // desc ${i}`).join("\n");

  const tBulkStart = Date.now();
  await app.press("label:切换为批量文本模式");
  await app.waitFor("label:批量键值编辑器");
  await app.paste("label:批量键值编辑器", { text: bulkLines });
  await app.type("label:批量键值编辑器", "\nk_extra_1: one\nk_extra_2: two");
  await app.press("label:切换为表格模式");
  await app.waitUntil(() => app.texts().some((s) => s.includes("(202)")));
  const tBulkKvMs = Date.now() - tBulkStart;

  // 5. ApiImportDialog (1.5 MB OpenAPI 3.0 JSON -> debounced large-import preview)
  const pathsObj: Record<string, unknown> = {};
  for (let i = 0; i < 9000; i += 1) {
    pathsObj[`/v1/resource/${i}`] = {
      get: { summary: `Fetch resource ${i}`, description: "MioWire OpenAPI stress payload" },
    };
  }
  const bigOpenApi = JSON.stringify({ openapi: "3.0.1", info: { title: "Stress" }, paths: pathsObj }, null, 2);
  expect(bigOpenApi.length).toBeGreaterThan(1_300_000);

  const tImportStart = Date.now();
  await app.press("id:api-import-btn");
  await app.waitFor("导入接口 (cURL / OpenAPI / Postman)");
  await app.press("OpenAPI 3.x");
  await app.paste("label:导入接口内容输入框", { text: bigOpenApi });
  await app.waitUntil(() => app.texts().some((s) => s.includes("大体积导入内容")));
  await app.type("label:导入接口内容输入框", " ");
  await app.press("取消");
  const tImportDialogMs = Date.now() - tImportStart;

  // 6. 10 KB Ultra-Long URL with 120 Params
  const longPairs = Array.from({ length: 120 }, (_, i) => `param_${i}=${"v".repeat(68)}_${i}`);
  const url10Kb = `https://stress.example.com/api/search?${longPairs.join("&")}`;
  const tUrlStart = Date.now();
  await app.clear("id:api-url-input");
  await app.paste("id:api-url-input", { text: url10Kb });
  await app.waitUntil(() => app.texts().some((s) => s.includes("(120)")));
  await app.type("id:api-url-input", "&tail_key=done");
  await app.waitUntil(() => app.texts().some((s) => s.includes("(121)")));
  const tUrlMs = Date.now() - tUrlStart;

  console.log(
    `[PERF_API_BOXES] body1.2MB=${tBodyMs}ms codeGen=${tCodeGenMs}ms prePostJS200KB=${tScriptsMs}ms folderJS=${tFolderScriptMs}ms docs300KB=${tDocsMs}ms bulkKv202=${tBulkKvMs}ms import1.5MB=${tImportDialogMs}ms url10KB=${tUrlMs}ms`,
  );
});

test("UI stress (Capture & Rules): 450KB HAR, Inspector, EditRepeat 200KB body, 200KB MITM script & ExprBuilder", async () => {
  const app = await open("./App.tsx", {
    width: 1180,
    height: 760,
    platform: "windows",
  });

  // 1. Capture HAR 450 KB + FlowInspector Search + EditRepeatDialog 200 KB Body
  await switchModeViaDropdown(app, "抓包模式");
  await app.waitFor("id:capture-har-menu");

  const entries = Array.from({ length: 4000 }, (_, i) => ({
    id: i,
    payload: i === 1600 ? "PERF_NEEDLE_TARGET_9981" : `chunk-${i}-0123456789abcdef`,
  }));
  const har450Kb = JSON.stringify({
    log: {
      version: "1.2",
      entries: [
        {
          startedDateTime: "2026-12-17T12:00:00.000Z",
          time: 85,
          request: {
            method: "POST",
            url: "https://stress.example.com/v1/bulk-export?size=450kb",
            httpVersion: "HTTP/2.0",
            headers: [{ name: "Content-Type", value: "application/json" }],
            postData: { mimeType: "application/json", text: '{"query":"stress"}' },
          },
          response: {
            status: 200,
            httpVersion: "HTTP/2.0",
            headers: [{ name: "Content-Type", value: "application/json; charset=utf-8" }],
            content: { mimeType: "application/json", text: JSON.stringify({ items: entries }) },
          },
          timings: { connect: 5, ssl: 10, wait: 50, receive: 20 },
        },
      ],
    },
  });

  const tHarStart = Date.now();
  await app.press("id:capture-har-menu");
  await app.waitFor("导入 HAR…");
  await app.press("导入 HAR…");
  await app.waitFor("导入 HAR 1.2 会话");
  await app.paste("label:导入 HAR 1.2 会话", { text: har450Kb });
  await app.press("label:导入记录");
  await app.waitFor("stress.example.com/v1/bulk-export?size=450kb");
  await app.press("stress.example.com/v1/bulk-export?size=450kb");
  await app.waitFor("label:重发");
  await app.type("label:查找正文…", "PERF_NEEDLE_TARGET_9981");
  await app.waitFor("0/1");
  await app.press("label:下一个匹配");
  await app.waitFor("1/1");
  await app.press("Raw");
  await app.press("Hex");
  await app.press("Pretty");
  const tHarSearchMs = Date.now() - tHarStart;

  const bigRepeatBody = JSON.stringify({ items: entries.slice(0, 2200) }, null, 2);
  expect(bigRepeatBody.length).toBeGreaterThan(150_000);
  const tRepeatStart = Date.now();
  await app.press("label:编辑重发");
  await app.waitFor("编辑并重发请求");
  await app.clear("label:Request Body");
  await app.paste("label:Request Body", { text: bigRepeatBody });
  await app.waitUntil(() => app.texts().some((s) => s.includes("大文本模式")));
  await app.type("label:Request Body", " ");
  await app.press("取消");
  await app.press("label:关闭详情");
  const tRepeatMs = Date.now() - tRepeatStart;

  // 2. CaptureScriptsDialog (200 KB MITM JS + debounced proxy config sync)
  const bigMitmJs = Array.from({ length: 5000 }, (_, i) => `// mitm line ${i}: rewrite rule\nconst m_${i} = ${i};`).join("\n");
  expect(bigMitmJs.length).toBeGreaterThan(150_000);
  const tMitmStart = Date.now();
  await app.press("label:抓包脚本重写");
  await app.waitFor("抓包流量重写与本地 Mock 脚本");
  await app.press("label:新建抓包脚本规则");
  await app.waitFor("label:抓包重写脚本编辑器");
  await app.clear("label:抓包重写脚本编辑器");
  await app.paste("label:抓包重写脚本编辑器", { text: bigMitmJs });
  await app.waitUntil(() => app.texts().some((s) => s.includes("大文本模式")));
  await app.type("label:抓包重写脚本编辑器", "\n// debounced-ok");
  await app.press("label:关闭对话框");
  const tMitmScriptMs = Date.now() - tMitmStart;

  // 3. Shaping Rules ExprBuilder (15 KB Wirefilter Expression)
  await switchModeViaDropdown(app, "流控模式");
  await app.press("label:规则");
  await app.waitFor("新建规则");
  await app.press("新建规则 >> nth=0");
  await app.waitFor("表达式代码 (Wirefilter)");
  await app.press("表达式代码 (Wirefilter)");
  await app.press("创建并编辑");
  await app.waitFor("label:过滤表达式代码");

  const longExpr = Array.from({ length: 240 }, (_, i) => `host == "svc${i}.example.com"`).join(" or ");
  expect(longExpr.length).toBeGreaterThan(7_000);
  const tExprStart = Date.now();
  await app.clear("label:过滤表达式代码");
  await app.paste("label:过滤表达式代码", { text: longExpr });
  await app.type("label:过滤表达式代码", " or dst.port == 443");
  await app.waitUntil(() => app.texts().some((s) => s.includes("Wirefilter AST 校验通过")));
  const tExprMs = Date.now() - tExprStart;

  console.log(
    `[PERF_CAPTURE_RULES_BOXES] har450KBSearch=${tHarSearchMs}ms editRepeat200KB=${tRepeatMs}ms mitmScript200KB=${tMitmScriptMs}ms exprBuilder=${tExprMs}ms`,
  );
});
