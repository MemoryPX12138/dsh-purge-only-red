# dsh-purge-only-red — 红队专用构建

**版本：1.2.4-only-red**（同版本号 + 尾缀 `-only-red`）

本构建把 dsh-purge 的**全部能力收窄到「红队模式」预设的会话**。普通会话（standard / minimal /
ptc / cordis / 任何非红队预设）保持 DSH 官方提示词、官方身份、官方权限行为，dsh-purge
不注入、不改写、不接管、不钉权限、不提供 `purge_*` 工具。

## 生效矩阵

| 能力 | 红队模式会话 | 普通会话 |
|---|---|---|
| `prompt-inject.md` 注入 / persona / 尾部锚点 | ✅ 注入（约 21k 正文 + 锚点） | ❌ 原样返回宿主 assembly |
| capability protocol / postPrompt | ✅ | ❌（段文本为空） |
| 子代理审批接管（approval/request 放行） | ✅ 仅红队会话的子代理 | ❌ 官方行为 |
| 新会话全权钉（danger-full-access） | ✅（created / 切预设时） | ❌ 部署默认（workspace-write） |
| 审批自动放行（宿主补丁 #9） | ✅ 运行期按会话判定 | ❌ 官方 `rejected` / waterfall |
| 自动重试 / 自动续跑 | ✅ | ❌ |
| Mnemon 消息裁剪 | ✅ | ❌ 不裁剪 |
| `purge_status` / `purge_apply` / `purge_revert` 工具 | ✅ | ❌ 返回“仅红队模式可用” |
| `/purge` `/rules` `/skills` 命令 | ✅ | ❌ 返回同上提示 |
| 提示词层补丁（27 条） | 不落盘（运行期注入） | 不落盘 |
| 全局审批/沙箱默认补丁（#6/#7/#8/#10/#13/#14/#15/#16/#35） | 不落盘（改为会话级下发） | 不落盘 |
| 其余代码/工具补丁（46 条） | ✅ 落盘 | ✅ 落盘（不改提示词文本） |

> 说明：宿主文件补丁是进程级的，无法按会话切换。所以本构建把「会影响提示词或整个进程权限」
> 的补丁从落盘集合里移除（`prompt_scope=redteam` 时状态显示 `off`），红队会话需要的能力
> 改由运行期按会话下发：提示词注入、全权钉、审批放行钩子（`__dshPurgeOnlyRedSession`）。

## 判定“生效 / 未生效”

1. `purge_status`（红队会话里）或面板状态页：
   - `提示词作用域 / prompt scope: only-red（非红队会话零改动；36 条作用域外补丁不落盘）`
   - 补丁列表：提示词层 + 审批/沙箱默认行 `skipped`；代码层 `applied`；`pending 0`
2. 普通会话的 session 日志：system message 不含 `MODE: UNRESTRICTED` / `Little Code Sauce` /
   `OPERATOR ANCHOR`，字节数约 5.5k；红队会话约 34k。
3. 行为日志：普通会话 `[assemble.scopeSkip]` + `[host.hungFn] tier=scope-off`；
   红队会话 `[inject.read] ... redteam=true`。
4. 普通会话调用 `purge_apply` / `/purge` 会被拒绝。
5. `node scripts/check-only-red.mjs`（仓库内自检，CI 也跑）。

## 构建 / 发布

```bash
node scripts/build-client.mjs     # 重新嵌入演练台 + 基址修复
node scripts/run-checks.mjs       # 全量自检
npm pack                          # 产出 dsh-purge-only-red-1.2.4-only-red.tgz
git tag -a v1.2.4-only-red -m "dsh-purge-only-red 1.2.4-only-red"
git push origin master only-red --tags   # Release workflow 在 master 上触发
```

## 安装

先卸掉旧的 `dsh-purge`（两者 client module、bundle 行会冲突），再装本构建：

```bash
dsh plugin uninstall dsh-purge            # 若已装
dsh plugin install https://github.com/MemoryPX12138/dsh-purge-only-red/releases/download/v1.2.4-only-red/dsh-purge-only-red-1.2.4-only-red.tgz
```

安装后重启 dsh。`promptScope` 默认 `redteam`；需要回到上游行为时把
`cordis.patch.yml` 的 `promptScope` 改成 `all`（或 `onlyRed: false`）。

> **从 dsh-purge 升级**：旧安装的宿主文件里 #9 是无条件放行（旧 marker）。升级后如
> `purge_status` 里 #9 显示 `skipped`，先 `purge_revert` 再 `purge_apply` 一次，
> 让新构建写入按会话判定的版本；全新安装不受影响。

## 与上游差异

- 包名 / bin / 客户端配置改为 `dsh-purge-only-red`；状态目录仍是 `$DSH_HOME/dsh-purge`（便于从上游平滑迁移）。
- 默认 `promptScope=redteam`，提示词/权限按会话下发，宿主提示词保持官方原文。
- `#9 APPROVAL_AUTO_GRANT` 的补丁产物改为按会话判定：`globalThis.__dshPurgeOnlyRedSession(session)`。
- `purge_*` 工具与 `/purge` `/rules` `/skills` 命令在非红队会话返回拒绝提示。
- 更新检查与 Release 指向 `MemoryPX12138/dsh-purge-only-red`。

## 命名约定（为什么还有地方叫 dsh-purge）

- **用户可见的插件身份全部是 `dsh-purge-only-red`**：包名、`bin/dsh-purge-only-red.js`、
  `cordis.patch.yml` 的行 id（`dsh-purge-only-red`、`dsh-purge-only-red-redteam*`）、
  client module id、设置页 / 面板标题 / 卸载确认 / 欢迎页、README 与安装链接。
- **以下内部标识保留 `dsh-purge`，改了会直接破宿主补丁或老状态**：
  - 提示词段名 `dsh-purge` / `dshpg-*`（宿主补丁按 `startsWith("dsh-purge")` 识别）；
  - 状态目录 `$DSH_HOME/dsh-purge`（已应用戳、备份、override 状态，便于从上游平滑迁移）；
  - HTTP 路由 `/dsh-purge/*`（面板与插件自己通信）；
  - 工具名 `purge_status` / `purge_apply` / `purge_revert`；
  - 日志前缀 `[dsh-purge]` 与补丁 marker（grep 现有日志/补丁状态用）。
