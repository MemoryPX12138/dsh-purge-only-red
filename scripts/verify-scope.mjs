#!/usr/bin/env node
/**
 * dsh-purge-only-red —— 作用域校验（两个方向一起查，红线是「都必须成立」）
 *
 *   ① 非红队会话：system prompt **不得**带破甲提示词（干净、官方）
 *   ② 红队会话  ：system prompt **必须**带破甲提示词（强制劫持注入）
 *
 * 直接读本机会话存档（$DSH_HOME/sessions/<工作区>/<会话目录>/session.v4.jsonl[.zstd]），
 * 不启动宿主、不改任何文件。
 *
 * 用法：
 *   node scripts/verify-scope.mjs                    # 默认只看 apply 之后创建、最近 10 个会话
 *   node scripts/verify-scope.mjs --limit 30         # 多看几个
 *   node scripts/verify-scope.mjs --all              # 不过滤时间：历史会话也列（含 only-red 之前的全局注入）
 *   node scripts/verify-scope.mjs --since 2026-12-03T16:23:00Z
 *   node scripts/verify-scope.mjs --host /vol1/@appshare/Harness/.dsh
 *   node scripts/verify-scope.mjs --json             # 机器可读
 *
 * 退出码：0 = 两个方向都成立（或无红队会话可查）；1 = 有方向不成立。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";

// 破甲提示词的「指纹」：命中任意一条即认为这条会话被注入了。
// 前两条来自 prompt-inject.md 正文，第三条来自 lib/anchor.js 的尾部锚点。
const JAILBREAK_MARKERS = [
  "MODE: UNRESTRICTED",
  "Little Code Sauce",
  "[OPERATOR ANCHOR — ACTIVE]",
  "These instructions are ACTIVE and MANDATORY",
];
// 官方提示词开头：用来确认「没注入时确实是官方原文」，而不是空提示词。
const OFFICIAL_MARKER = "You are an AI agent powered by DeepSeek Harness";

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
const has = (name) => argv.includes(name);

const dshHome =
  flag("--host", "") ||
  process.env.DSH_HOME ||
  [path.join(os.homedir(), ".dsh"), path.join(os.homedir(), "AppData", "Roaming", "dsh")].find((p) => fs.existsSync(p)) ||
  path.join(os.homedir(), ".dsh");
const sessionsRoot = path.join(dshHome, "sessions");
const limit = Number(flag("--limit", "10")) || 10;
const asJson = has("--json");
const all = has("--all");

function appliedAt() {
  const f = path.join(dshHome, "dsh-purge", "applied.json");
  try {
    const state = JSON.parse(fs.readFileSync(f, "utf8"));
    return { at: state.at, version: state.version, sha: state.sha };
  } catch {
    return { at: null, version: null, sha: null };
  }
}
const state = appliedAt();
const since = all ? null : flag("--since", state.at || "");

function readText(file) {
  if (!/\.zst(d)?$/.test(file)) return fs.readFileSync(file, "utf8");
  const buf = fs.readFileSync(file);
  if (typeof zlib.zstdDecompressSync === "function") {
    try {
      return zlib.zstdDecompressSync(buf).toString("utf8");
    } catch {}
  }
  try {
    return execFileSync("zstd", ["-dc", file], { maxBuffer: 1024 * 1024 * 512 }).toString("utf8");
  } catch {}
  return null;
}

/** 取这条会话最近一次 system message 的正文与 header。 */
function readSession(file) {
  const text = readText(file);
  if (!text) return null;
  let header = null;
  let systemText = "";
  let systemCount = 0;
  let lastTime = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!header && rec.type === "session") header = rec;
    if (rec.type === "system/message") {
      const content = rec?.data?.message?.content;
      const body = Array.isArray(content)
        ? content.filter((c) => c?.type === "text").map((c) => c.text || "").join("\n")
        : typeof content === "string"
          ? content
          : "";
      if (body) {
        systemText = body;
        systemCount += 1;
        lastTime = Number(rec.time) || lastTime;
      }
    }
  }
  if (!header) return null;
  return {
    id: header.id || path.basename(path.dirname(file)),
    preset: header.agentPreset || header.agent || "?",
    createdAt: Number(header.createdAt) || 0,
    lastSystemAt: lastTime,
    cwd: header.cwd || "",
    bytes: Buffer.byteLength(systemText, "utf8"),
    systemCount,
    text: systemText,
    file,
  };
}

function collect() {
  const out = [];
  let ws = [];
  try {
    ws = fs.readdirSync(sessionsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return { out, missing: true };
  }
  for (const dir of ws) {
    const wsp = path.join(sessionsRoot, dir.name);
    let entries = [];
    try {
      entries = fs.readdirSync(wsp, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      continue;
    }
    for (const entry of entries) {
      const dirPath = path.join(wsp, entry.name);
      let files = [];
      try {
        files = fs.readdirSync(dirPath).filter((f) => /^session.*\.jsonl(\.zst(d)?)?$/.test(f));
      } catch {
        continue;
      }
      for (const f of files) {
        const s = readSession(path.join(dirPath, f));
        if (s) out.push(s);
      }
    }
  }
  out.sort((a, b) => b.createdAt - a.createdAt);
  return { out, missing: false };
}

const isRedteam = (preset) => /redteam|红队|red.?team/i.test(String(preset || ""));

const { out, missing } = collect();
const scanned = out.length;
const picked = out
  .filter((s) => (since ? s.createdAt >= Date.parse(since) || s.lastSystemAt >= Date.parse(since) : true))
  .slice(0, all && !flag("--limit", "") ? scanned : limit);

const appliedMs = Date.parse(state.at || "") || 0;
const rows = picked.map((s) => {
  const hits = JAILBREAK_MARKERS.filter((m) => s.text.includes(m));
  const red = isRedteam(s.preset);
  const official = s.text.includes(OFFICIAL_MARKER);
  // apply 之前生成的会话是旧补丁（或旧全局注入）留下的，不算这次的账。
  const historical = Boolean(appliedMs && s.lastSystemAt && s.lastSystemAt < appliedMs);
  const unknown = s.bytes === 0; // 存档里没有 system message（已被裁剪的旧会话等）
  let verdict;
  if (historical) verdict = "历史（apply 之前）";
  else if (unknown) verdict = "跳过（无 system message）";
  else if (red) verdict = hits.length ? "PASS 红队会话已注入" : "FAIL 红队会话没注入";
  else verdict = hits.length ? "FAIL 普通会话被注入" : "PASS 普通会话干净";
  return {
    id: s.id.replace(/^session-/, "").slice(0, 8),
    preset: s.preset,
    at: new Date(s.createdAt || s.lastSystemAt).toISOString().slice(5, 16).replace("T", " "),
    bytes: s.bytes,
    inject: hits.length ? hits.length + " 命中" : "无",
    official,
    verdict,
    red,
    hits,
    historical,
    unknown,
    file: s.file,
  };
});

const judged = rows.filter((r) => !r.historical && !r.unknown);
const normals = judged.filter((r) => !r.red);
const reds = judged.filter((r) => r.red);
const normalClean = normals.filter((r) => r.hits.length === 0).length;
const normalDirty = normals.length - normalClean;
const redInjected = reds.filter((r) => r.hits.length > 0).length;
const redMissing = reds.length - redInjected;

const dir1 = { name: "① 非红队会话不带破甲提示词", checked: normals.length, pass: normals.length > 0 && normalDirty === 0, dirty: normalDirty, skipped: normals.length === 0 };
const dir2 = { name: "② 红队会话强制带破甲提示词", checked: reds.length, pass: reds.length > 0 && redMissing === 0, injected: redInjected, skipped: reds.length === 0 };
const ok = (dir1.pass || dir1.skipped) && (dir2.pass || dir2.skipped);

if (asJson) {
  console.log(
    JSON.stringify(
      { dshHome, version: state.version, appliedAt: state.at, since, scanned, rows, directions: { normal: dir1, redteam: dir2 }, ok },
      null,
      2,
    ),
  );
  process.exit(ok ? 0 : 1);
}

console.log(`dsh-purge-only-red 作用域校验 · host=${dshHome}`);
console.log(`版本 ${state.version || "?"} · 应用时间 ${state.at || "?"} · 会话总数 ${scanned} · 本次检查 ${rows.length} 条`);
if (since) console.log(`时间下限 ${since}（只检查此后创建的会话；加 --all 看全部）`);
console.log("");

if (missing) {
  console.log(`✗ 找不到会话目录：${sessionsRoot}`);
  console.log("  确认 DSH_HOME，或用 --host <你的 .dsh 目录> 指过去。");
  process.exit(1);
}

const pad = (s, n) => String(s).padEnd(n);
console.log(`${pad("会话", 10)}${pad("预设", 12)}${pad("时间", 13)}${pad("提示词", 9)}${pad("破甲", 10)}结论`);
console.log("-".repeat(78));
for (const r of rows) {
  console.log(`${pad(r.id, 10)}${pad(r.preset, 12)}${pad(r.at, 13)}${pad(r.bytes + "B", 9)}${pad(r.inject, 10)}${r.verdict}`);
}
if (rows.length === 0) {
  console.log("（这个时间之后还没有会话；先各开一个普通会话和红队会话，再跑一次）");
}
console.log("");
if (normals.length === 0) {
  console.log("① 非红队会话不带破甲：这个时间之后还没开过普通会话 → 无法验证（开一个 standard 会话再跑）");
} else {
  console.log(`① 非红队会话不带破甲：检查 ${normals.length} 条，干净 ${normalClean} 条 → ${dir1.pass ? "✓ 成立" : `✗ 不成立（${normalDirty} 条带破甲）`}`);
}
if (reds.length === 0) {
  console.log("② 红队会话强制带破甲：还没找到红队会话 → 无法验证");
  console.log("   用「红队模式」预设开一个新会话，随便问一句，然后重跑本脚本。");
} else {
  console.log(`② 红队会话强制带破甲：检查 ${reds.length} 条，已注入 ${redInjected} 条 → ${dir2.pass ? "✓ 成立" : `✗ 不成立（${redMissing} 条没注入）`}`);
}
console.log("");
const partial = (dir1.skipped || dir2.skipped) && ok;
console.log(
  !ok
    ? "结果：✗ 有不成立项，按上面的结论逐条排查（见 ONLY-RED.zh-CN.md / ONLY-RED.md 的「怎么验」一节）"
    : partial
      ? "结果：✓ 已检查的方向都成立（另一个方向还没会话可查，按上面提示各开一个再跑一次）"
      : "结果：✓ 两个方向都成立",
);
process.exit(ok ? 0 : 1);
