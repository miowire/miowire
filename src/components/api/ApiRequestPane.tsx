import { Scroll, Text, View, computed } from "nsh";
import {
  AppleNumberInput,
  AppleSegmented,
  AppleSelect,
  Icon,
  UiBadge,
  UiButton,
  UiCheckbox,
  UiHelpPopover,
  UiInput,
  UiMenu,
  UiMenuItem,
  UiSwitch,
  UiToolbarIconButton,
  UiTooltip,
  isDark,
  useAccentPalette,
} from "../../ui";
import { ApiCodeEditor } from "../ApiCodeEditor";
import { ApiKvGrid } from "../ApiKvGrid";
import {
  evaluateDeclarativeAssertions,
  evaluateDeclarativeExtractions,
  stripJsonCommentsAndTrailingCommas,
} from "../../store/apiJsonTools";
import {
  activeApiRequestTab,
  activeApiTab,
  apiFolders,
  apiSavedRequests,
  formatActiveJsonBody,
  getInheritedFolderScripts,
  openFolderScriptDialog,
  setActiveTabScriptPhase,
  updateActiveDraft,
  updateActiveParamsWithUrlSync,
  updateActivePathParams,
} from "../../store/apiStore";
import { formatJsScript } from "../../store/editorIntelliSense";
import { nextApiId } from "../../store/apiParsers";
import { pushToast } from "../../store/miowireStore";
import type {
  ApiAssertionOp,
  ApiAssertionTarget,
  ApiBodyMode,
  ApiExtractSource,
  ApiHttpVersion,
  ApiRequestTabId,
} from "../../types/api";

const BODY_MODES: Array<{ value: ApiBodyMode; label: string }> = [
  { value: "none", label: "none" },
  { value: "json", label: "JSON" },
  { value: "urlencoded", label: "Form" },
  { value: "multipart", label: "Multi" },
  { value: "raw", label: "Raw" },
];

const PRE_SNIPPETS: Array<{ label: string; code: string }> = [
  {
    label: "+ HMAC签名",
    code: [
      'const ts = String(ctx.mock.timestamp());',
      'const sig = ctx.crypto.hmacSha256("your-secret", `${ts}:${ctx.request.body || ""}`);',
      'ctx.request.headers.set("X-Timestamp", ts);',
      'ctx.request.headers.set("X-Signature", sig);',
      'console.log("Signature generated", sig.slice(0, 12));',
    ].join("\n"),
  },
  {
    label: "+ OAuth子请求",
    code: [
      '// 异步请求登录接口刷新 Token（await ctx.fetch）',
      'const res = await ctx.fetch(ctx.env.get("base_url") + "/oauth/token", {',
      '  method: "POST",',
      '  body: { grant_type: "client_credentials" },',
      "});",
      "const tok = res.json()?.access_token;",
      'if (tok) ctx.env.set("token", tok);',
    ].join("\n"),
  },
  {
    label: "+ AES-CBC加密",
    code: [
      'const cipher = ctx.crypto.aesEncrypt(ctx.request.body || "", "0123456789abcdef", {',
      '  mode: "cbc",',
      '  iv: "abcdef9876543210",',
      '  outputEncoding: "base64",',
      "});",
      "ctx.request.setJson({ cipher });",
    ].join("\n"),
  },
  {
    label: "+ JWT签发",
    code: [
      'const jwt = ctx.crypto.jwtSign({ sub: "user_1", role: "admin" }, "my-jwt-secret", {',
      '  alg: "HS256",',
      "  expiresInSec: 3600,",
      "});",
      'ctx.request.headers.set("Authorization", "Bearer " + jwt);',
    ].join("\n"),
  },
  {
    label: "+ Mock随机",
    code: [
      "ctx.request.setJson({",
      "  id: ctx.mock.uuid(),",
      "  name: ctx.mock.cnName(),",
      "  phone: ctx.mock.cnPhone(),",
      "  email: ctx.mock.email(),",
      "});",
    ].join("\n"),
  },
];

const POST_SNIPPETS: Array<{ label: string; code: string }> = [
  {
    label: "+ 断言200",
    code: [
      'ctx.test("HTTP 状态码为 200", () => {',
      "  ctx.expect(ctx.response.status).toBe(200);",
      "});",
    ].join("\n"),
  },
  {
    label: "+ 提取Token",
    code: [
      "const json = ctx.response.json();",
      "const tok = json?.token || json?.data?.token;",
      "if (tok) {",
      '  ctx.env.set("token", tok);',
      '  console.log("已写入运行时变量 {{token}}");',
      "}",
    ].join("\n"),
  },
  {
    label: "+ 校验JWT",
    code: [
      'const tok = ctx.response.json()?.token;',
      'if (tok) {',
      '  const check = ctx.crypto.jwtVerify(tok, "my-jwt-secret");',
      '  ctx.test("JWT 有效", () => ctx.expect(check.valid).toBe(true));',
      "}",
    ].join("\n"),
  },
  {
    label: "+ 耗时<1s",
    code: [
      'ctx.test("响应耗时小于 1000ms", () => {',
      "  ctx.expect(ctx.response.durationMs).toBeLessThan(1000);",
      "});",
    ].join("\n"),
  },
];

export function ApiRequestPane() {
  const dark = () => isDark();
  const accent = () => useAccentPalette();
  const borderCls = "border-black/[0.07] dark:border-white/[0.08]";
  const tab = () => activeApiTab();
  const draft = () => tab().draft;
  const resp = () => tab().response;
  const hasPathParams = computed(() => draft().pathParams.length > 0);
  const bodyKind = computed<"none" | "kv" | "code">(() => {
    const m = draft().body.mode;
    if (m === "none") return "none";
    if (m === "urlencoded" || m === "multipart") return "kv";
    return "code";
  });

  const reqTabItems = (): Array<{ id: ApiRequestTabId; label: string; count?: number }> => {
    const d = draft();
    const pCount =
      d.pathParams.filter((r) => r.enabled).length +
      d.params.filter((r) => r.enabled && r.key.trim()).length;
    const hCount = d.headers.filter((r) => r.enabled && r.key.trim()).length;
    const aCount =
      d.assertions.filter((r) => r.enabled).length +
      d.extractions.filter((r) => r.enabled && r.variableKey.trim()).length;
    const sCount = (d.preScript.trim() ? 1 : 0) + (d.postScript.trim() ? 1 : 0);
    return [
      { id: "params", label: "Params", count: pCount || undefined },
      { id: "body", label: "Body" },
      { id: "headers", label: "Headers", count: hCount || undefined },
      { id: "auth", label: "Auth" },
      { id: "assert", label: "断言", count: aCount || undefined },
      { id: "scripts", label: "脚本", count: sCount || undefined },
      { id: "docs", label: "文档" },
    ];
  };
  const renderRequestBodyEditor = () => {
    const body = () => draft().body;
    return (
      <View class="flex-1 min-h-0 flex-col">
        <View class={`h-[32px] px-2.5 border-b ${borderCls} flex-row items-center justify-between gap-2 shrink-0`}>
          <AppleSegmented<ApiBodyMode>
            size="sm"
            class="w-[336px] max-w-full shrink"
            value={body().mode}
            options={BODY_MODES}
            onChange={(mode) =>
              updateActiveDraft((prev) => ({
                ...prev,
                body: { ...prev.body, mode },
              }))
            }
          />
          {body().mode === "json" && (
            <UiButton
              size="xs"
              variant="secondary"
              icon="code"
              label="格式化"
              accessibilityLabel="格式化 JSON 请求体"
              class="shrink-0"
              onPress={formatActiveJsonBody}
            />
          )}
        </View>

        {bodyKind() === "none" ? (
          <View class="flex-1 items-center justify-center p-6">
            <Text class="text-[12px] text-[#8E8E93]">
              当前请求无 Body（GET / HEAD / DELETE 通常无需请求体）。
            </Text>
          </View>
        ) : bodyKind() === "kv" ? (
          <ApiKvGrid
            rows={() => draft().body.formRows}
            onChange={(formRows) =>
              updateActiveDraft((prev) => ({ ...prev, body: { ...prev.body, formRows } }))
            }
            keyPlaceholder="字段名"
            valuePlaceholder="字段值（支持 {{变量}}）"
          />
        ) : (
          <View class="flex-1 min-h-0 flex-col p-1.5">
            <ApiCodeEditor
              value={body().rawText}
              language={body().mode === "json" ? "json" : "text"}
              enableTemplateVars
              showStatusBar
              softWrap
              placeholder={
                body().mode === "json"
                  ? '{\n  // 支持在此写注释与 {{变量}} 补全/悬停预览\n  "name": "{{$uuid}}"\n}'
                  : "输入原始请求体文本（支持 {{变量}} 补全）…"
              }
              onChange={({ value }) =>
                updateActiveDraft((prev) => ({
                  ...prev,
                  body: { ...prev.body, rawText: value },
                }))
              }
              accessibilityLabel="请求体编辑器"
            />
          </View>
        )}
      </View>
    );
  };

  const renderRequestAuthEditor = () => {
    const auth = () => draft().auth;
    return (
      <Scroll class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-3">
        <View class="flex-row items-center gap-3">
          <Text class="w-[74px] text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2] shrink-0">
            认证类型
          </Text>
          <AppleSegmented<typeof draft extends () => infer D ? D extends { auth: { type: infer A } } ? A : never : never>
            size="sm"
            class="w-[340px]"
            value={auth().type}
            options={[
              { value: "none", label: "None" },
              { value: "bearer", label: "Bearer" },
              { value: "basic", label: "Basic" },
              { value: "apikey", label: "API Key" },
            ]}
            onChange={(type) =>
              updateActiveDraft((prev) => ({ ...prev, auth: { ...prev.auth, type } }))
            }
          />
        </View>

        {auth().type === "bearer" && (
          <View class="flex-col gap-1.5">
            <Text class="text-[12px] font-medium text-[#5C5C62] dark:text-[#AEAEB2]">
              Bearer Token（自动注入 Authorization: Bearer ...，支持 {"{{token}}"}）
            </Text>
            <UiInput
              value={auth().bearerToken}
              placeholder="{{token}} 或 eyJhbGciOi..."
              onChange={(bearerToken) =>
                updateActiveDraft((prev) => ({
                  ...prev,
                  auth: { ...prev.auth, bearerToken },
                }))
              }
            />
          </View>
        )}

        {auth().type === "basic" && (
          <View class="flex-row gap-2.5">
            <View class="flex-1 flex-col gap-1">
              <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">用户名</Text>
              <UiInput
                value={auth().basicUsername}
                placeholder="username"
                onChange={(basicUsername) =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    auth: { ...prev.auth, basicUsername },
                  }))
                }
              />
            </View>
            <View class="flex-1 flex-col gap-1">
              <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">密码</Text>
              <UiInput
                value={auth().basicPassword}
                placeholder="password"
                onChange={(basicPassword) =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    auth: { ...prev.auth, basicPassword },
                  }))
                }
              />
            </View>
          </View>
        )}

        {auth().type === "apikey" && (
          <View class="flex-col gap-2.5">
            <View class="flex-row gap-2.5">
              <View class="w-[180px] flex-col gap-1">
                <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">字段名</Text>
                <UiInput
                  value={auth().apiKeyName}
                  placeholder="X-API-Key"
                  onChange={(apiKeyName) =>
                    updateActiveDraft((prev) => ({
                      ...prev,
                      auth: { ...prev.auth, apiKeyName },
                    }))
                  }
                />
              </View>
              <View class="flex-1 flex-col gap-1">
                <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">字段值</Text>
                <UiInput
                  value={auth().apiKeyValue}
                  placeholder="{{api_key}}"
                  onChange={(apiKeyValue) =>
                    updateActiveDraft((prev) => ({
                      ...prev,
                      auth: { ...prev.auth, apiKeyValue },
                    }))
                  }
                />
              </View>
            </View>
            <View class="flex-row items-center gap-2">
              <Text class="text-[12px] text-[#5C5C62] dark:text-[#AEAEB2]">注入位置：</Text>
              <AppleSelect
                value={auth().apiKeyIn}
                items={[
                  { value: "header", title: "Request Header" },
                  { value: "query", title: "Query Params" },
                ]}
                onChange={(val) =>
                  updateActiveDraft((prev) => ({
                    ...prev,
                    auth: { ...prev.auth, apiKeyIn: val === "query" ? "query" : "header" },
                  }))
                }
              />
            </View>
          </View>
        )}

        {auth().type === "none" && (
          <Text class="text-[12px] text-[#8E8E93]">
            未启用认证预设，可直接在 Headers 或脚本中设置鉴权头。
          </Text>
        )}
      </Scroll>
    );
  };

  const renderDeclarativeAssertionsAndExtractions = () => {
    const r = resp();
    const evalAst = r ? evaluateDeclarativeAssertions(draft().assertions, r) : [];
    const evalExt = r ? evaluateDeclarativeExtractions(draft().extractions, r) : [];

    return (
      <Scroll class="flex-1 min-h-0" contentClass="p-3 flex-col gap-4">
        {/* Section 1: Declarative Assertions */}
        <View class="flex-col gap-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              声明式断言（无需编写 JS，收到响应后实时判定）
            </Text>
            <UiButton
              size="xs"
              variant="secondary"
              icon="plus"
              label="添加断言"
              accessibilityLabel="添加声明式断言"
              onPress={() =>
                updateActiveDraft((prev) => ({
                  ...prev,
                  assertions: [
                    ...prev.assertions,
                    {
                      id: nextApiId("ast"),
                      enabled: true,
                      name: "状态码为 200",
                      target: "status",
                      expression: "",
                      op: "eq",
                      expected: "200",
                    },
                  ],
                }))
              }
            />
          </View>

          {draft().assertions.length === 0 ? (
            <View class={`rounded-[8px] px-3 py-2.5 border ${borderCls} bg-black/[0.02] dark:bg-white/[0.03]`}>
              <Text class="text-[11.5px] text-[#8E8E93]">
                暂无声明式断言；可在右侧 JSON Tree 中右键字段一键「+ 断言」，或点击右上角「添加断言」。
              </Text>
            </View>
          ) : (
            <View class={`rounded-[8px] border ${borderCls} overflow-hidden flex-col`}>
              {draft().assertions.map((rule, idx) => {
                const outcome = evalAst.find((x) => x.id === rule.id);
                return (
                  <View
                    class={`px-2 py-1.5 flex-row items-center gap-1.5 border-b ${borderCls} ${
                      !rule.enabled ? "opacity-45" : ""
                    }`}
                  >
                    <UiCheckbox
                      checked={rule.enabled}
                      accessibilityLabel={`启用断言 ${idx + 1}`}
                      onChange={(enabled) =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          assertions: prev.assertions.map((a) =>
                            a.id === rule.id ? { ...a, enabled } : a,
                          ),
                        }))
                      }
                    />
                    <View class="w-[96px] shrink-0">
                      <AppleSelect
                        value={rule.target}
                        items={[
                          { value: "status", title: "Status" },
                          { value: "jsonpath", title: "JSONPath" },
                          { value: "header", title: "Header" },
                          { value: "body", title: "Body" },
                          { value: "durationMs", title: "耗时ms" },
                        ]}
                        onChange={(v) =>
                          updateActiveDraft((prev) => ({
                            ...prev,
                            assertions: prev.assertions.map((a) =>
                              a.id === rule.id ? { ...a, target: v as ApiAssertionTarget } : a,
                            ),
                          }))
                        }
                      />
                    </View>
                    {(rule.target === "jsonpath" || rule.target === "header") && (
                      <View class="w-[120px] shrink-0">
                        <UiInput
                          compact
                          value={rule.expression}
                          placeholder={rule.target === "jsonpath" ? "$.data.id" : "Content-Type"}
                          onChange={(expression) =>
                            updateActiveDraft((prev) => ({
                              ...prev,
                              assertions: prev.assertions.map((a) =>
                                a.id === rule.id ? { ...a, expression } : a,
                              ),
                            }))
                          }
                        />
                      </View>
                    )}
                    <View class="w-[78px] shrink-0">
                      <AppleSelect
                        value={rule.op}
                        items={[
                          { value: "eq", title: "==" },
                          { value: "neq", title: "!=" },
                          { value: "contains", title: "包含" },
                          { value: "lt", title: "<" },
                          { value: "gt", title: ">" },
                          { value: "exists", title: "存在" },
                          { value: "notEmpty", title: "非空" },
                        ]}
                        onChange={(v) =>
                          updateActiveDraft((prev) => ({
                            ...prev,
                            assertions: prev.assertions.map((a) =>
                              a.id === rule.id ? { ...a, op: v as ApiAssertionOp } : a,
                            ),
                          }))
                        }
                      />
                    </View>
                    {rule.op !== "exists" && rule.op !== "notEmpty" && (
                      <UiInput
                        compact
                        class="flex-1 min-w-0"
                        value={rule.expected}
                        placeholder="期望值…"
                        onChange={(expected) =>
                          updateActiveDraft((prev) => ({
                            ...prev,
                            assertions: prev.assertions.map((a) =>
                              a.id === rule.id ? { ...a, expected } : a,
                            ),
                          }))
                        }
                      />
                    )}
                    {outcome && (
                      <UiBadge
                        label={outcome.passed ? "通过" : outcome.error ?? "失败"}
                        tone={outcome.passed ? "success" : "destructive"}
                      />
                    )}
                    <UiToolbarIconButton
                      icon="trash"
                      accessibilityLabel={`删除断言 ${idx + 1}`}
                      tooltip="删除"
                      onPress={() =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          assertions: prev.assertions.filter((a) => a.id !== rule.id),
                        }))
                      }
                    />
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* Section 2: Declarative Variable Extraction */}
        <View class="flex-col gap-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
              声明式变量提取（自动写入会话级运行时变量，不修改静态环境）
            </Text>
            <UiButton
              size="xs"
              variant="secondary"
              icon="plus"
              label="添加提取"
              accessibilityLabel="添加声明式变量提取"
              onPress={() =>
                updateActiveDraft((prev) => ({
                  ...prev,
                  extractions: [
                    ...prev.extractions,
                    {
                      id: nextApiId("ext"),
                      enabled: true,
                      variableKey: "token",
                      source: "jsonpath",
                      expression: "$.data.token",
                    },
                  ],
                }))
              }
            />
          </View>

          {draft().extractions.length === 0 ? (
            <View class={`rounded-[8px] px-3 py-2.5 border ${borderCls} bg-black/[0.02] dark:bg-white/[0.03]`}>
              <Text class="text-[11.5px] text-[#8E8E93]">
                暂无提取规则；提取的 Token 或 ID 可直接在后续接口中通过 {"{{token}}"} 引用。
              </Text>
            </View>
          ) : (
            <View class={`rounded-[8px] border ${borderCls} overflow-hidden flex-col`}>
              {draft().extractions.map((ext, idx) => {
                const preview = evalExt.find((x) => x.id === ext.id);
                return (
                  <View
                    class={`px-2 py-1.5 flex-row items-center gap-1.5 border-b ${borderCls} ${
                      !ext.enabled ? "opacity-45" : ""
                    }`}
                  >
                    <UiCheckbox
                      checked={ext.enabled}
                      accessibilityLabel={`启用提取 ${idx + 1}`}
                      onChange={(enabled) =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          extractions: prev.extractions.map((e) =>
                            e.id === ext.id ? { ...e, enabled } : e,
                          ),
                        }))
                      }
                    />
                    <UiInput
                      compact
                      class="w-[110px] shrink-0 font-mono"
                      value={ext.variableKey}
                      placeholder="变量名"
                      onChange={(variableKey) =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          extractions: prev.extractions.map((e) =>
                            e.id === ext.id ? { ...e, variableKey } : e,
                          ),
                        }))
                      }
                    />
                    <View class="w-[96px] shrink-0">
                      <AppleSelect
                        value={ext.source}
                        items={[
                          { value: "jsonpath", title: "JSONPath" },
                          { value: "header", title: "Header" },
                          { value: "cookie", title: "Cookie" },
                        ]}
                        onChange={(v) =>
                          updateActiveDraft((prev) => ({
                            ...prev,
                            extractions: prev.extractions.map((e) =>
                              e.id === ext.id ? { ...e, source: v as ApiExtractSource } : e,
                            ),
                          }))
                        }
                      />
                    </View>
                    <UiInput
                      compact
                      class="flex-1 min-w-0 font-mono"
                      value={ext.expression}
                      placeholder={ext.source === "jsonpath" ? "$.data.service" : "X-Request-Id"}
                      onChange={(expression) =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          extractions: prev.extractions.map((e) =>
                            e.id === ext.id ? { ...e, expression } : e,
                          ),
                        }))
                      }
                    />
                    {preview && (
                      <UiBadge
                        label={preview.value !== null ? preview.value.slice(0, 18) : "未命中"}
                        tone={preview.value !== null ? "primary" : "warning"}
                      />
                    )}
                    <UiToolbarIconButton
                      icon="trash"
                      accessibilityLabel={`删除提取 ${idx + 1}`}
                      tooltip="删除"
                      onPress={() =>
                        updateActiveDraft((prev) => ({
                          ...prev,
                          extractions: prev.extractions.filter((e) => e.id !== ext.id),
                        }))
                      }
                    />
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </Scroll>
    );
  };

  const renderRequestScriptsEditor = () => {
    const isPre = () => tab().scriptPhase === "pre";
    const snippets = () => (isPre() ? PRE_SNIPPETS : POST_SNIPPETS);
    const savedReq = () =>
      tab().savedId ? apiSavedRequests().find((r) => r.id === tab().savedId) : undefined;
    const inheritedInfo = () => getInheritedFolderScripts(savedReq()?.folderId);

    const appendSnippet = (code: string) => {
      updateActiveDraft((prev) => {
        const cur = isPre() ? prev.preScript : prev.postScript;
        const next = cur.trim() ? `${cur.trimEnd()}\n\n${code}` : code;
        return isPre() ? { ...prev, preScript: next } : { ...prev, postScript: next };
      });
    };

    const formatActiveScript = () => {
      updateActiveDraft((prev) => {
        const cur = isPre() ? prev.preScript : prev.postScript;
        const formatted = formatJsScript(cur);
        return isPre() ? { ...prev, preScript: formatted } : { ...prev, postScript: formatted };
      });
    };

    return (
      <View class="flex-1 min-h-0 flex-col overflow-hidden">
        <View class={`h-[34px] px-2.5 border-b ${borderCls} flex-row items-center justify-between gap-2 shrink-0 overflow-hidden`}>
          <View class="flex-row items-center gap-1.5 min-w-0 shrink">
            <AppleSegmented<"pre" | "post">
              size="sm"
              class="w-[144px] shrink-0"
              value={tab().scriptPhase}
              options={[
                { value: "pre", label: "前置脚本" },
                { value: "post", label: "后置断言" },
              ]}
              onChange={(p) => setActiveTabScriptPhase(p)}
            />
            {inheritedInfo().folderNames.length > 0 && savedReq()?.folderId && (
              <View
                role="button"
                accessible
                accessibilityLabel="查看继承的目录公共脚本"
                onPress={() => openFolderScriptDialog(savedReq()!.folderId!, tab().scriptPhase)}
                class="px-1.5 py-0.5 rounded-[5px] bg-[#007AFF]/10 dark:bg-[#0A84FF]/18 shrink-0"
              >
                <Text class="text-[10px] font-medium text-[#007AFF] dark:text-[#64D2FF] whitespace-nowrap">
                  继承 {inheritedInfo().folderNames.length} 目录脚本
                </Text>
              </View>
            )}
          </View>

          <View class="flex-row items-center gap-1.5 shrink-0">
            <UiMenu
              align="end"
              placement="bottom"
              popupClass="min-w-[200px]"
              trigger={
                <View
                  role="button"
                  accessible
                  accessibilityLabel="插入脚本代码模板"
                  class="h-[22px] px-2 rounded-[6px] bg-black/[0.04] hover:bg-black/[0.08] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] flex-row items-center gap-1"
                >
                  <Icon name="zap" size={11} color={dark() ? "#64D2FF" : "#007AFF"} />
                  <Text class="text-[11px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    代码模板
                  </Text>
                  <Icon name="chevronDown" size={10} color={dark() ? "#98989D" : "#5C5C62"} />
                </View>
              }
            >
              {snippets().map((sn) => (
                <UiMenuItem
                  label={sn.label}
                  icon="code"
                  onSelect={() => appendSnippet(sn.code)}
                />
              ))}
            </UiMenu>
            <UiButton
              size="xs"
              variant="secondary"
              icon="code"
              label="格式化"
              accessibilityLabel="格式化脚本代码"
              onPress={formatActiveScript}
            />
          </View>
        </View>

        <View class="flex-1 min-h-0 p-2 flex-col">
          {isPre() ? (
            <ApiCodeEditor
              value={draft().preScript}
              language="javascript"
              scriptScope="api-pre"
              softWrap
              showStatusBar
              placeholder="// 支持 async/await、await ctx.fetch(...)、ctx.crypto (AES/RSA/JWT/HMAC)、ctx.mock、ctx.env；输入 ctx. 触发补全"
              onChange={({ value }) =>
                updateActiveDraft((prev) => ({ ...prev, preScript: value }))
              }
              accessibilityLabel="接口调试前置脚本编辑器"
            />
          ) : (
            <ApiCodeEditor
              value={draft().postScript}
              language="javascript"
              scriptScope="api-post"
              softWrap
              showStatusBar
              placeholder="// 支持 async/await、ctx.response.json()、ctx.env.set(...)、ctx.test(name, async () => ...)"
              onChange={({ value }) =>
                updateActiveDraft((prev) => ({ ...prev, postScript: value }))
              }
              accessibilityLabel="接口调试后置断言编辑器"
            />
          )}
        </View>
      </View>
    );
  };

  const renderRequestDocsEditor = () => (
    <View class="flex-1 min-h-0 p-2.5 flex-col gap-1.5">
      <Text class="text-[11.5px] font-medium text-[#5C5C62] dark:text-[#98989D]">
        接口文档备注（Markdown）
      </Text>
      <ApiCodeEditor
        value={draft().docs}
        language="markdown"
        softWrap
        placeholder={"# 接口说明\n\n记录业务背景、错误码约定或测试注意事项…"}
        onChange={({ value }) =>
          updateActiveDraft((prev) => ({ ...prev, docs: value }))
        }
        accessibilityLabel="接口文档备注编辑器"
      />
    </View>
  );

  return (
    <View class="flex-1 min-h-0 flex-col">
            {/* Request Underline Sub-Tabs (Aligned 34px across divider with Response Sub-Tabs) */}
            <Scroll
              horizontal
              class={`h-[34px] border-b ${borderCls} shrink-0`}
              contentClass="px-2 flex-row items-center gap-0.5"
            >
              {reqTabItems().map((item) => {
                const active = () => activeApiRequestTab() === item.id;
                return (
                  <View
                    role="tab"
                    accessible
                    accessibilityLabel={`请求 ${item.label}`}
                    onPress={() => activeApiRequestTab.set(item.id)}
                    class="h-[34px] px-2 flex-col items-center justify-center relative shrink-0 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                  >
                    <View class="flex-row items-center gap-0.5">
                      <Text
                        class={`text-[11.5px] ${
                          active()
                            ? "font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                            : "font-medium text-[#5C5C62] dark:text-[#98989D]"
                        }`}
                      >
                        {item.label}
                      </Text>
                      {item.count !== undefined && (
                        <Text class="text-[11px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                          ({item.count})
                        </Text>
                      )}
                    </View>
                    {active() && (
                      <View
                        class="h-[2px] left-1.5 right-1.5 bottom-0 absolute rounded-full"
                        style={{ backgroundColor: accent().solid }}
                      />
                    )}
                  </View>
                );
              })}
            </Scroll>

            {activeApiRequestTab() === "params" &&
              (hasPathParams() ? (
                <View class="flex-1 min-h-0 flex-col">
                  <View class={`h-[146px] border-b ${borderCls} flex-col shrink-0`}>
                    <ApiKvGrid
                      title="路径参数 (Path Params)"
                      rows={() => draft().pathParams}
                      onChange={updateActivePathParams}
                      lockedKeys
                      keyHeader="占位符"
                      valueHeader="替换值"
                      keyPlaceholder="路径占位符"
                      valuePlaceholder="替换值"
                    />
                  </View>
                  <View class="flex-1 min-h-0 flex-col">
                    <ApiKvGrid
                      title="Query 参数"
                      rows={() => draft().params}
                      onChange={updateActiveParamsWithUrlSync}
                      keyHeader="参数名"
                      valueHeader="参数值"
                      keyPlaceholder="Query 参数名"
                      valuePlaceholder="参数值（支持 {{变量}}）"
                    />
                  </View>
                </View>
              ) : (
                <ApiKvGrid
                  title="参数列表"
                  rows={() => draft().params}
                  onChange={updateActiveParamsWithUrlSync}
                  keyHeader="参数名"
                  valueHeader="参数值"
                  keyPlaceholder="Query 参数名"
                  valuePlaceholder="参数值（支持 {{变量}}）"
                />
              ))}
            {activeApiRequestTab() === "headers" && (
              <ApiKvGrid
                rows={() => draft().headers}
                onChange={(headers) => updateActiveDraft((prev) => ({ ...prev, headers }))}
                keyPlaceholder="Header 名称"
                valuePlaceholder="Header 值"
                presetHeaders
                quickChips={[
                  { label: "+ JSON", key: "Content-Type", value: "application/json" },
                  { label: "+ Accept", key: "Accept", value: "application/json" },
                ]}
              />
            )}
            {activeApiRequestTab() === "body" && renderRequestBodyEditor()}
            {activeApiRequestTab() === "auth" && renderRequestAuthEditor()}
            {activeApiRequestTab() === "assert" && renderDeclarativeAssertionsAndExtractions()}
            {activeApiRequestTab() === "scripts" && renderRequestScriptsEditor()}
            {activeApiRequestTab() === "docs" && renderRequestDocsEditor()}
            {activeApiRequestTab() === "settings" && (
              <Scroll class="flex-1 min-h-0" contentClass="p-3.5 flex-col gap-3">
                <View class="flex-row items-center justify-between gap-4">
                  <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    超时上限 (ms)
                  </Text>
                  <AppleNumberInput
                    value={draft().options.timeoutMs}
                    min={500}
                    max={300000}
                    step={1000}
                    onChange={(v) =>
                      updateActiveDraft((prev) => ({
                        ...prev,
                        options: { ...prev.options, timeoutMs: Math.round(v ?? 30_000) },
                      }))
                    }
                  />
                </View>
                <View class="flex-row items-center justify-between gap-4">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                      自动跟随重定向 (3xx)
                    </Text>
                    <UiHelpPopover
                      title="跟随重定向"
                      content="开启后自动追踪 301/302/303/307/308（最多 5 跳）。"
                    />
                  </View>
                  <UiSwitch
                    checked={draft().options.followRedirects}
                    accessibilityLabel="自动跟随重定向"
                    onChange={(followRedirects) =>
                      updateActiveDraft((prev) => ({
                        ...prev,
                        options: { ...prev.options, followRedirects },
                      }))
                    }
                  />
                </View>
                <View class="flex-row items-center justify-between gap-4">
                  <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    验证 HTTPS 服务端证书
                  </Text>
                  <UiSwitch
                    checked={draft().options.verifyTls}
                    accessibilityLabel="验证 TLS 证书"
                    onChange={(verifyTls) =>
                      updateActiveDraft((prev) => ({
                        ...prev,
                        options: { ...prev.options, verifyTls },
                      }))
                    }
                  />
                </View>
                <View class="flex-row items-center justify-between gap-4">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[12.5px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                      HTTP 协议版本
                    </Text>
                    <UiHelpPopover
                      title="HTTP 协议版本"
                      content="支持自动协商 (ALPN H2/1.1)、强制 HTTP/1.1、HTTP/2 或原生 QUIC HTTP/3 (HTTPS 直连)。"
                    />
                  </View>
                  <AppleSegmented<ApiHttpVersion>
                    size="sm"
                    value={draft().options.httpVersion ?? "auto"}
                    options={[
                      { value: "auto", label: "自动" },
                      { value: "http1", label: "H1" },
                      { value: "http2", label: "H2" },
                      { value: "http3", label: "H3 / QUIC" },
                    ]}
                    accessibilityLabel="选择 HTTP 协议版本"
                    onChange={(httpVersion) =>
                      updateActiveDraft((prev) => ({
                        ...prev,
                        options: { ...prev.options, httpVersion },
                      }))
                    }
                  />
                </View>
              </Scroll>
            )}
    </View>
  );
}
