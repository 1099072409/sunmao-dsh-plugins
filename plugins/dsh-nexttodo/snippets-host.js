// 常用语料 · 宿主半边（由 jsong-project 在 apply 时挂载）
//
// 为什么在这里：独立的 jsong-snippets 插件节点在 DSH 里从未被 apply（路由 404、无任何
// 诊断痕迹），而 jsong-project 的加载链路是实证可用的。所以把宿主路由并进这条已知可用的
// 链路，客户端 chip 仍由 dsh-jsong-snippets 的 client 半边提供，存储与接口保持不变。
//
// 暴露两个本机同源路由：
//   GET  /plugin/jsong-snippets/api/list    列出全部语料
//   POST /plugin/jsong-snippets/api/action  save（新建/更新）/ delete
// 存储：<storeFile>（默认 ~/.dsh/jsong-snippets/snippets.json），
// 条目 { id, title, text, createdAt, updatedAt }；写走串行队列 + 临时文件改名原子顶替。
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const PREFIX = '/plugin/jsong-snippets'

const USER_HOME = String(process.env.USERPROFILE || process.env.HOME || '').replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')
const DSH_DIR = String(process.env.DSH_HOME || (USER_HOME ? `${USER_HOME}/.dsh` : '.dsh')).replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')

const SNIPPET_DEFAULTS = {
  storeFile: `${DSH_DIR}/jsong-snippets/snippets.json`,
  maxSnippets: 200,
  maxTextChars: 8000,
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

function norm(p) {
  return String(p ?? '').trim().replace(/\\/g, '/')
}

function isLocalRequest(request) {
  try {
    const addr = request.socket?.remoteAddress ?? ''
    const host = request.headers?.host ?? ''
    const hostname = String(host).split(':')[0] ?? ''
    return LOCAL_HOSTS.has(addr) || LOCAL_HOSTS.has(hostname)
  } catch {
    return false
  }
}

function sendJson(response, status, data) {
  const body = JSON.stringify(data)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(body)
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > 1_000_000) {
        reject(new Error('请求体过大'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf-8')
        resolve(text ? JSON.parse(text) : {})
      } catch (error) {
        reject(new Error(`请求体不是合法 JSON：${error?.message ?? error}`))
      }
    })
    request.on('error', reject)
  })
}

async function loadStore(file) {
  try {
    const raw = await readFile(file, 'utf-8')
    const data = JSON.parse(raw)
    if (Array.isArray(data?.snippets)) return data
  } catch {
    // 文件不存在或坏了都按空库起步（坏文件会被下一次写入覆盖掉）
  }
  return { version: 1, snippets: [] }
}

async function saveStore(file, store) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  await writeFile(tmp, JSON.stringify(store, null, 2), 'utf-8')
  await rename(tmp, file)
}

/**
 * 挂载语料路由。失败不抛——jsong-project 的主功能（项目/记忆注入）不能被它拖垮。
 * @param {object} ctx cordis 上下文（需具备 webServer 与 effect）
 * @param {object} [options] 覆盖配置（storeFile / maxSnippets / maxTextChars）
 * @returns {boolean} 是否挂载成功
 */
export function mountSnippets(ctx, options = {}) {
  const cfg = { ...SNIPPET_DEFAULTS, ...options }
  const file = norm(cfg.storeFile)
  const diagFile = path.join(path.dirname(file), 'diag.txt')
  let ioQueue = Promise.resolve()

  const serialize = (task) => {
    const run = ioQueue.then(task, task)
    ioQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  try {
    writeFileSync(
      diagFile,
      `snippets host mounted via jsong-project at ${new Date().toISOString()}\n` +
        `webServer=${typeof ctx.webServer}\n` +
        `webServer.register=${typeof ctx.webServer?.register}\n` +
        `storeFile=${file}\n`,
      'utf-8',
    )
  } catch {
    /* 诊断写入失败不影响主流程 */
  }

  if (typeof ctx?.webServer?.register !== 'function') return false

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/api/list`,
        handler: async (request, response) => {
          if (!isLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '只接受本机同源请求' })
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            response.writeHead(405, { allow: 'GET, HEAD' })
            return response.end()
          }
          try {
            const store = await loadStore(file)
            const snippets = [...store.snippets].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
            sendJson(response, 200, { ok: true, snippets, maxTextChars: cfg.maxTextChars })
          } catch (error) {
            sendJson(response, 500, { ok: false, error: error?.message ?? String(error) })
          }
        },
      }),
    'jsong-snippets: list route',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}/api/action`,
        handler: async (request, response) => {
          if (!isLocalRequest(request)) return sendJson(response, 403, { ok: false, error: '只接受本机同源请求' })
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' })
            return response.end()
          }
          try {
            const body = await readJsonBody(request)
            const action = String(body?.action ?? '')
            const result = await serialize(async () => {
              const store = await loadStore(file)
              const snippets = store.snippets ?? []

              if (action === 'save') {
                const title = String(body?.title ?? '').trim()
                const text = String(body?.text ?? '').replace(/\r\n/g, '\n').trim()
                if (!title) throw new Error('标题不能为空')
                if (!text) throw new Error('内容不能为空')
                if (text.length > cfg.maxTextChars) {
                  throw new Error(`内容超长（${text.length} > ${cfg.maxTextChars} 字符）`)
                }
                const now = Date.now()
                const id = body?.id ? String(body.id) : randomUUID()
                const existing = snippets.findIndex((item) => item.id === id)
                if (existing >= 0) {
                  snippets[existing] = { ...snippets[existing], title, text, updatedAt: now }
                } else {
                  if (snippets.length >= cfg.maxSnippets) {
                    throw new Error(`语料已满（上限 ${cfg.maxSnippets} 条），请先删除部分条目`)
                  }
                  snippets.push({ id, title, text, createdAt: now, updatedAt: now })
                }
                await saveStore(file, { ...store, snippets })
                return { saved: id }
              }

              if (action === 'delete') {
                const id = String(body?.id ?? '')
                const next = snippets.filter((item) => item.id !== id)
                if (next.length === snippets.length) throw new Error('条目不存在或已删除')
                await saveStore(file, { ...store, snippets: next })
                return { deleted: id }
              }

              throw new Error(`未知动作：${action || '(空)'}`)
            })
            sendJson(response, 200, { ok: true, ...result })
          } catch (error) {
            sendJson(response, 400, { ok: false, error: error?.message ?? String(error) })
          }
        },
      }),
    'jsong-snippets: action route',
  )

  return true
}
