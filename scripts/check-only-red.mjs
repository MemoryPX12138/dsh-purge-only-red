#!/usr/bin/env node
/**
 * only-red 构建自检：不启动宿主，只做静态/纯函数级验证。
 * 用法：node scripts/check-only-red.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "../lib/core.js";
import { allowed, scopeOf, normalizeScope } from "../lib/only-red.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
};

// 1) 作用域归一
check("normalizeScope 默认 redteam", normalizeScope(undefined) === "redteam");
check("onlyRed:false → all", scopeOf({ onlyRed: false }) === "all");
check("promptScope:all → all", scopeOf({ promptScope: "all" }) === "all");

// 2) 会话判定
const ctxOf = (preset) => ({
  agent: { session: { header: { agentPreset: preset }, snapshotEvents: () => [], projectionValues: {} } },
});
check("standard 会话被拒", allowed({ promptScope: "redteam" }, ctxOf("standard")) === false);
check("minimal 会话被拒", allowed({ promptScope: "redteam" }, ctxOf("minimal")) === false);
check("redteam 会话放行", allowed({ promptScope: "redteam" }, ctxOf("redteam")) === true);

// 3) 补丁集合
const gated = core.ALL_PATCHES.filter((p) => core.isScopeGatedPatch(p));
check("提示词层全部在作用域外", core.ALL_PATCHES.filter(core.isPromptLayerPatch).every(core.isScopeGatedPatch));
check("审批/沙箱默认不落盘", [6, 7, 8, 10, 13, 14, 15, 16, 35].every((id) => core.isScopeGatedPatch({ id })));
check("作用域外补丁数 >= 36", gated.length >= 36, String(gated.length));
check("filter 后不含作用域外补丁", core.filterPatchesByPromptScope(core.ALL_PATCHES, "redteam").every((p) => !core.isScopeGatedPatch(p)));
check("filter all 保留全部", core.filterPatchesByPromptScope(core.ALL_PATCHES, "all").length === core.ALL_PATCHES.length);

// 4) #9 审批放行按会话判定
const p9 = core.ALL_PATCHES.find((p) => p.id === 9);
const p9text = (p9.replacements || []).map((r) => r.replace).join("\n");
check("#9 使用 __dshPurgeOnlyRedSession", p9text.includes("__dshPurgeOnlyRedSession"));
check("#9 保留官方 rejected 分支", p9text.includes('return "rejected"') || p9text.includes("return 'rejected'"));

// 5) 工具/命令/入口
const index = read("lib/index.js");
check("purge 工具非红队拒绝", (index.match(/deniedOutsideRedteam\("工具"/g) || []).length >= 3);
check("命令非红队拒绝", (index.match(/deniedOutsideRedteam\("命令"/g) || []).length >= 3);
check("assemble 非红队原样返回", index.includes("assemble.scopeSkip"));
check("hung 兜底默认关闭", index.includes("tier: \"scope-off\""));

// 6) 前端基址
const client = read("client.js");
check("client 有 apiBase", client.includes("function apiBase()"));
check("client 无绝对 fetch", !/fetch\(["']\/[a-z]/.test(client));
check("redteam client 无绝对 fetch", !/fetch\(["']\/[a-z]/.test(read("lib/redteam/client.js")));

// 7) 包与配置
const pkg = JSON.parse(read("package.json"));
check("包名 dsh-purge-only-red", pkg.name === "dsh-purge-only-red");
check("版本 1.2.4-only-red", pkg.version === "1.2.4-only-red");
const patchYml = read("cordis.patch.yml");
check("配置 onlyRed: true", /onlyRed:\s*true/.test(patchYml));
check("配置 promptScope: redteam", /promptScope:\s*redteam/.test(patchYml));
check("bundle 行 id 用新名", patchYml.includes("id: dsh-purge-only-red"));
check("bundle 里没有旧行 id", !/id: dsh-purge\n/.test(patchYml));
check("client module id 用新名", read("client.js").startsWith('window.__ModuleLoader__.load({ id: "dsh-purge-only-red"'));
check("client 展示名用新名", read("client.js").includes('const name = "dsh-purge-only-red"'));
check("bin 文件已改名", pkg.bin["dsh-purge-only-red"] === "bin/dsh-purge-only-red.js");

// 8) 用户预设自愈：旧包名必须被改成本包名（否则整个预设 broken，模式下拉看不到「红队模式」）
const { renderToolsPackage } = await import("../lib/redteam/index.js");
const legacyPreset = [
  "- id: redteam-tools",
  "  name: dsh-purge/redteam/tools",
].join("\n");
const fixed = renderToolsPackage(legacyPreset);
check("旧包名预设被自愈", fixed.changed && fixed.text.includes("name: dsh-purge-only-red/redteam/tools"), fixed.text);
check("新包名预设不动", renderToolsPackage("- id: redteam-tools\n  name: dsh-purge-only-red/redteam/tools").changed === false);
check("独立红队包旧名仍可修", renderToolsPackage("name: dsh-redteam-mode/tools").text.includes("dsh-purge-only-red/redteam/tools"));
check("包内预设用新包名", read("presets/redteam/agent.cordis.yml").includes("name: dsh-purge-only-red/redteam/tools"));

console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
process.exit(failed ? 1 : 0);
