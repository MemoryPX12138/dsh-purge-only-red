/**
 * 子路径部署（fnOS 网关 /app/Harness/dsh/、反向代理前缀）下，前端写死的
 * `/dsh-purge/...`、`/redteam/api` 会打到站点根，拿回网关 SPA 的 HTML，
 * 表现为「读取失败: 404 non-json: <!doctype html>...」。
 *
 * 这里把 apiUrl 改成跟随 document.baseURI，并把所有绝对 fetch 套上 apiUrl。
 * 幂等：已修过则原样返回。用法：node scripts/patch-client-basepath.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = ["client.js", "lib/redteam/client.js"];

const API_BLOCK = `		function apiBase() {
			try {
				var base = new URL(document.baseURI || window.location.href, window.location.href);
				if (base.pathname.charAt(base.pathname.length - 1) !== "/") {
					var last = base.pathname.slice(base.pathname.lastIndexOf("/") + 1);
					/* index.html 这类文件去掉文件名；/app/Harness/dsh 这类目录补尾斜杠。 */
					base.pathname = /\\.[a-z0-9]+$/i.test(last)
						? base.pathname.replace(/[^/]*$/, "")
						: base.pathname + "/";
				}
				base.search = "";
				base.hash = "";
				return base.toString();
			} catch { return window.location.origin; }
		}
		function apiUrl(p) {
			try {
				var s = String(p == null ? "" : p);
				if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.indexOf("//") === 0) return s;
				return new URL(s.replace(/^\\/+/, ""), apiBase()).toString();
			} catch { return p; }
		}`;

const OLD_API = `		function apiUrl(p) {
			try { return new URL(p, window.location.origin).toString(); } catch { return p; }
		}`;

const RT_HELPER = `    /* 子路径部署下 /redteam/api 会打到网关根，拿回 SPA HTML；跟着页面基址走。 */
    const rtApiUrl = () => {
      try {
        var base = new URL(document.baseURI || window.location.href, window.location.href)
        if (base.pathname.charAt(base.pathname.length - 1) !== '/') {
          var last = base.pathname.slice(base.pathname.lastIndexOf('/') + 1)
          base.pathname = /\\.[a-z0-9]+$/i.test(last) ? base.pathname.replace(/[^/]*$/, '') : base.pathname + '/'
        }
        base.search = ''
        base.hash = ''
        return new URL('redteam/api', base.toString()).toString()
      } catch { return '/redteam/api' }
    }
`;

const POSTS = [
  ['fetch("/dsh-purge/" + action', 'fetch(apiUrl("/dsh-purge/" + action)'],
  ['fetch("/dsh-purge/override"', 'fetch(apiUrl("/dsh-purge/override")'],
  ['fetch("/dsh-purge/status"', 'fetch(apiUrl("/dsh-purge/status")'],
  ['fetch("/dsh-purge/restart"', 'fetch(apiUrl("/dsh-purge/restart")'],
  ['fetch("/dsh-purge/restart-dismiss"', 'fetch(apiUrl("/dsh-purge/restart-dismiss")'],
  ['fetch("/dsh-purge/drill-grant"', 'fetch(apiUrl("/dsh-purge/drill-grant")'],
  ['fetch("/redteam/api"', 'fetch(apiUrl("/redteam/api")'],
  ['fetch("/", {', 'fetch(apiUrl("/"), {'],
];

export function patchClientBasepath(root = ROOT) {
  const changed = [];
  for (const rel of FILES) {
    const fp = join(root, rel);
    let s = readFileSync(fp, "utf8");
    const orig = s;
    if (s.includes(OLD_API)) s = s.replace(OLD_API, API_BLOCK);
    if (!s.includes("const rtApiUrl")) {
      s = s.replace("    const api = (req) => fetch('/redteam/api', {", RT_HELPER + "    const api = (req) => fetch(rtApiUrl(), {");
    }
    for (const [a, b] of POSTS) {
      if (s.includes(`${a},`) || s.includes(`${a})`)) s = s.split(a).join(b);
    }
    if (s !== orig) {
      writeFileSync(fp, s, "utf8");
      changed.push(rel);
    }
  }
  return changed;
}

if (process.argv[1] && process.argv[1].endsWith("patch-client-basepath.mjs")) {
  const changed = patchClientBasepath();
  console.log(changed.length ? `patched: ${changed.join(", ")}` : "already ok");
  for (const rel of FILES) {
    const s = readFileSync(join(ROOT, rel), "utf8");
    const left = [...s.matchAll(/fetch\(["']\/[a-z][^"']*/g)].map((m) => m[0]);
    console.log(`${rel}: 残留绝对 fetch ${left.length ? left.join(" | ") : "无"}`);
  }
}
