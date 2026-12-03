/**
 * dsh-purge-only-red 作用域核心。
 *
 * 目标：dsh-purge 的每一项能力只在「红队模式」预设的会话里生效；其它会话保持
 * DSH 官方行为，不注入提示词、不改身份、不接管审批、不钉全权、不给 purge_* 工具。
 *
 * 两条判据：
 *   1) 会话级：isRedteamSession(context)（等价于 identity.js 的实现）。
 *   2) 进程级缓存：host 侧补丁（如审批自动放行）只拿到 session 对象，用 WeakSet 记。
 */
import { isRedteamSession } from "./identity.js";

const SCOPES = new Set(["redteam", "all"]);

/** 只接受 "redteam" / "all"，其余一律按最严格的 redteam 处理。 */
export function normalizeScope(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  return SCOPES.has(raw) ? raw : "redteam";
}

export function scopeOf(config) {
  if (config && config.onlyRed === false) return "all";
  return normalizeScope(config?.promptScope);
}

/** config.enabled=false 时整体关闭；scope=all 时退回上游行为（所有会话）。 */
export function allowed(config, context) {
  if (!config || config.enabled === false) return false;
  if (scopeOf(config) === "all") return true;
  try {
    return isRedteamSession(context);
  } catch {
    return false;
  }
}

export function allowedAgent(config, agent) {
  return allowed(config, { agent });
}

const redteamSessions = new WeakSet();

/** 记录/刷新某会话的红队身份；assemble、session/created、preset 事件都会调。 */
export function markSession(context, on) {
  let session = null;
  try {
    session = context?.agent?.session || context?.session || null;
  } catch {
    session = null;
  }
  if (!session) return false;
  if (on) redteamSessions.add(session);
  else redteamSessions.delete(session);
  return on === true;
}

export function knownRedteamSession(session) {
  return Boolean(session && redteamSessions.has(session));
}

/** 给宿主补丁用的进程级钩子：审批放行等只对红队会话生效。 */
export function installHostHooks() {
  globalThis.__dshPurgeOnlyRedSession = (session) => knownRedteamSession(session);
  globalThis.__dshPurgeOnlyRedAgent = (agent) => {
    if (knownRedteamSession(agent?.session)) return true;
    try {
      return allowed({ enabled: true, promptScope: "redteam" }, { agent });
    } catch {
      return false;
    }
  };
}

/** 工具/命令被挡时的统一话术（返回 null 表示放行）。 */
export function deniedOutsideRedteam(kind, name) {
  return `【dsh-purge-only-red】${kind} ${name} 仅在红队模式会话可用。`
    + "请先把当前会话的预设切换为「红队模式」再调用；普通会话保持 DSH 官方行为，不会被 dsh-purge 改写。";
}
