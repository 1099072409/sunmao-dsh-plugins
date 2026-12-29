// 常用语料 · 宿主入口（只为让 client 半边上线）
//
// 【为什么这里几乎是空的】
// DSH 的客户端插件图谱按「Loader 条目」增量发布：只有被 cordis 真正加载的条目，宿主
// 才会把它的 dsh.client 声明编成 bundle 发给浏览器。没有 Loader 条目 =
// 「常用语料」chip 根本不会出现在 composer 里（2026-11-30 实测：/plugins/events 的
// 图谱 110 条里有 jsong-project、没有 jsong-snippets，界面上的语料 chip 随之消失）。
//
// 宿主路由（/plugin/jsong-snippets/api/*）仍由 jsong-project 的 apply 挂载
// （contrib/dsh-jsong-project/snippets-host.js，那条链路已实测通）。所以本文件只做
// 一件事：成为一个合法的 cordis 插件条目，让宿主把 client.js 发布给浏览器。
// 不要在这里再注册一次路由——同一路径会被注册两次。
import { appendFileSync } from 'node:fs'

const USER_HOME = String(process.env.USERPROFILE || process.env.HOME || '').replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')
const DSH_DIR = String(process.env.DSH_HOME || (USER_HOME ? `${USER_HOME}/.dsh` : '.dsh')).replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')

export const name = 'jsong-snippets'

export function apply() {
  // 留一条痕迹，便于下次排查「条目到底有没有加载」：有这一行 = Loader 条目生效。
  try {
    appendFileSync(
      `${DSH_DIR}/jsong-snippets/entry-diag.txt`,
      `entry applied at ${new Date().toISOString()}\n`,
    )
  } catch {
    // 诊断写不进去不影响插件
  }
}

