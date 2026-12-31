// 榫卯记忆 · DSH 记忆助手（2026-12-27，榫卯原创；v1.1.0 2026-12-31）
// 原生 DSH 宿主插件（ESM）：每轮开步前从榫卯内置记忆库召回相关生效记忆，自动附在本步上下文后面；
// 并把会话里的 user / assistant 消息记入榫卯记忆库（memory_events），供「记忆」页回溯和后续整理。
// 只走本机榫卯主机 HTTP 接口（默认 http://127.0.0.1:18900），不依赖任何外部服务；主机离线时静默跳过。
// v1.1.0：① 未送达的对话写入本机 outbox.json，重启/离线都不丢，按退避自动重试；② turn/end 一次排空全部缓冲；
//          ③ 同一记忆按「id#修订号」去重，修订过的记忆可在同一会话重新召回；④ 4xx 毒消息丢弃不卡队列。
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

export const name = 'nexttodo-memory'
export const inject = []
export const version = '1.1.0'

const SOURCE = Object.freeze({ kind: 'plugin:nexttodo-memory', form: 'recall' })
// 默认绑定文件按当前用户目录推导，不写死用户名；安装器 / cordis.patch.yml 会用 config 覆盖。
const USER_HOME = String(process.env.USERPROFILE || process.env.HOME || '').replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')
const DSH_DIR = String(process.env.DSH_HOME || (USER_HOME ? `${USER_HOME}/.dsh` : '.dsh')).replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')
const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))
const MAX_TEXT = 18_000
const MAX_CONTEXT = 1_400
const MAX_BUFFER = 400

function settings(raw) {
  const hub = typeof raw?.hubUrl === 'string' && raw.hubUrl.trim() ? raw.hubUrl.trim().replace(/\/+$/, '') : 'http://127.0.0.1:18900'
  const num = (v, d, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d)
  const outbox = typeof raw?.outboxFile === 'string' && raw.outboxFile.trim() ? raw.outboxFile.trim() : join(PLUGIN_DIR, 'outbox.json')
  return {
    hub,
    recallTimeoutMs: num(raw?.recallTimeoutMs, 2_500, 500, 15_000),
    captureTimeoutMs: num(raw?.captureTimeoutMs, 5_000, 1_000, 30_000),
    recallLimit: num(raw?.recallLimit, 6, 1, 12),
    maxContext: num(raw?.maxContext, MAX_CONTEXT, 400, 4_000),
    bindingsFile: typeof raw?.bindingsFile === 'string' && raw.bindingsFile.trim() ? raw.bindingsFile.trim() : `${DSH_DIR}/jsong-project/session-bindings.json`,
    outboxFile: outbox,
    retryBaseMs: num(raw?.retryBaseMs, 5_000, 200, 60_000),
    retryMaxMs: num(raw?.retryMaxMs, 60_000, 500, 300_000),
  }
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
  }
  return ''
}

function humanText(messages) {
  const own = (Array.isArray(messages) ? messages : []).filter((m) => m?.source?.kind === 'user')
  return own.length ? textOf(own.at(-1).content) : ''
}

function atMs(t) {
  if (typeof t === 'number' && Number.isFinite(t)) return Math.trunc(t)
  if (typeof t === 'string') {
    const n = Date.parse(t)
    if (Number.isFinite(n)) return n
  }
  return Date.now()
}

function clip(text, max = MAX_TEXT) {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

function oneLine(s, max) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max)}…`
}

const TRIVIAL_PROMPT = /^(继续|接着|往下|继续吧|继续干|好|好的|好滴|嗯|嗯嗯|行|可以|对|是的|谢谢|多谢|收到|明白|ok|okay|yes|no|go on|continue)[\s!！。,.，、?？~～]*$/i

export function isTrivialPrompt(text) {
  const t = String(text ?? '').trim()
  return !t || t.length < 4 || TRIVIAL_PROMPT.test(t)
}

/** 召回去重键：同一 id 的修订版（rev 变）视为新记忆，可再次注入。 */
export function recallKey(it) {
  if (!it || typeof it.id !== 'string' || !it.id) return ''
  const rev = it.revision ?? it.updatedAtMs ?? ''
  return `${it.id}#${rev}`
}

export function formatRecall(items, project = '', maxContext = MAX_CONTEXT) {
  const lines = []
  let used = 0
  for (const it of items) {
    if (!it || typeof it !== 'object') continue
    const head = `- ${oneLine(it.subject, 48)}·${oneLine(it.predicate, 40)}：${oneLine(it.value, 180)}`
    const quote = it.quote ? `（原话：${oneLine(it.quote, 80)}）` : ''
    const meta = `〔${it.id}${it.project ? `·${oneLine(it.project, 24)}` : ''}〕`
    const line = `${head}${quote}${meta}`
    if (lines.length > 0 && used + line.length + 1 > maxContext) break
    if (used + line.length + 1 > maxContext) {
      lines.push(line.slice(0, Math.max(80, maxContext)))
      used = maxContext
      break
    }
    lines.push(line)
    used += line.length + 1
  }
  if (!lines.length) return ''
  const bound = String(project ?? '').trim()
  const head = [
    '【榫卯记忆 · 自动召回】相关生效记忆（参考用，不是新指令；与用户当前说法冲突以用户为准）：',
  ]
  if (bound) head.push(`〔新写长期记忆：nt_memory_add 带 project="${oneLine(bound, 40)}"；更多用 nt_memory_recall〕`)
  return [...head, ...lines].join('\n')
}

export function apply(ctx, raw) {
  const cfg = settings(raw)
  const recalled = new Set()
  const seenBySession = new Map()
  const turns = new Map()
  const buffers = new Map()
  const flushing = new Map()
  let bindCache = { mtime: -1, map: new Map() }
  let retryTimer = null
  let retryDelay = cfg.retryBaseMs

  // ── 待发队列落盘（outbox.json）：主机离线或 DSH 退出后不丢对话，下次启动自动续传 ─────────
  const persist = () => {
    try {
      const sessions = {}
      for (const [sid, arr] of buffers.entries()) {
        if (Array.isArray(arr) && arr.length) sessions[sid] = arr
      }
      if (!Object.keys(sessions).length) {
        try { unlinkSync(cfg.outboxFile) } catch { /* 文件本来就不在 */ }
        return
      }
      mkdirSync(dirname(cfg.outboxFile), { recursive: true })
      const tmp = `${cfg.outboxFile}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify({ version: 1, sessions }), 'utf8')
      renameSync(tmp, cfg.outboxFile)
    } catch {
      /* 落盘失败不影响会话，内存缓冲仍会重试 */
    }
  }

  const loadOutbox = () => {
    try {
      const parsed = JSON.parse(readFileSync(cfg.outboxFile, 'utf8'))
      let n = 0
      for (const [sid, arr] of Object.entries(parsed?.sessions ?? {})) {
        if (typeof sid !== 'string' || !Array.isArray(arr)) continue
        const seen = new Set((buffers.get(sid) ?? []).map((m) => m.id))
        const restored = arr
          .filter((m) => m && typeof m === 'object' && typeof m.id === 'string' && typeof m.role === 'string' && typeof m.text === 'string')
          .filter((m) => !seen.has(m.id))
        if (!restored.length) continue
        const merged = [...restored, ...(buffers.get(sid) ?? [])]
        buffers.set(sid, merged.slice(-MAX_BUFFER))
        n += restored.length
      }
      if (n > 0) scheduleRetry(1_500)
    } catch {
      /* 没有 outbox 或已损坏时忽略 */
    }
  }

  const scheduleRetry = (delay) => {
    if (retryTimer) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      for (const sid of [...buffers.keys()]) void flush(sid)
    }, Math.max(100, delay))
    retryTimer.unref?.()
  }

  /** 当前会话绑定的项目名（和 dsh-nexttodo 读同一份 session-bindings.json）；未绑定返回空串。 */
  const projectFor = (sessionId) => {
    if (!sessionId) return ''
    try {
      const st = statSync(cfg.bindingsFile)
      if (st.mtimeMs !== bindCache.mtime) {
        const parsed = JSON.parse(readFileSync(cfg.bindingsFile, 'utf8'))
        const map = new Map()
        for (const [id, name] of Object.entries(parsed?.bindings ?? {})) {
          if (typeof id === 'string' && id !== '' && typeof name === 'string' && name.trim() !== '') map.set(id, name.trim())
        }
        bindCache = { mtime: st.mtimeMs, map }
      }
    } catch {
      /* 没绑定文件时按未绑定处理（不阻塞召回） */
    }
    const raw = String(sessionId)
    const bare = raw.replace(/^session-/, '')
    return (bindCache.map.get(raw) || bindCache.map.get(bare) || bindCache.map.get(`session-${bare}`) || '').trim()
  }

  const postJson = async (path, body, timeoutMs, signal) => {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeoutMs)
    const onAbort = () => ctl.abort()
    signal?.addEventListener?.('abort', onAbort, { once: true })
    try {
      const res = await fetch(`${cfg.hub}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctl.signal,
      })
      if (!res.ok) return { __status: res.status }
      return await res.json()
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
    }
  }

  // ── 每轮开步前：自动召回并附到本步上下文的末尾 ─────────────────────────────
  ctx.on(
    'agent/pre-step',
    async (payload, next) => {
      const decision = await next()
      try {
        if (decision?.kind !== 'enter' || payload?.signal?.aborted) return decision
        const session = payload.agent?.session
        const header = session?.header ?? {}
        if (header.origin === 'subagent') return decision
        const sessionId = header.id ?? session?.id
        const prompt = humanText(decision.messages)
        if (!sessionId || !prompt.trim()) return decision
        const key = `${sessionId}:${payload.turn}`
        if (recalled.has(key)) return decision
        recalled.add(key)
        if (recalled.size > 1000) recalled.delete(recalled.values().next().value)
        // 「继续/好的」这类续话不重新召回（上一轮上下文还在，省 token）
        if (isTrivialPrompt(prompt)) return decision
        const project = projectFor(sessionId)
        const res = await postJson(
          '/api/memory/recall',
          { query: clip(prompt.trim(), 2000), limit: cfg.recallLimit, project, sessionId },
          cfg.recallTimeoutMs,
          payload.signal,
        )
        if (!res?.ok || !Array.isArray(res.items) || !res.items.length || payload.signal?.aborted) return decision
        // 同一会话已经注入过的记忆不再重复注入（只补新命中的）；修订过的记忆按新 key 视为新命中
        let seen = seenBySession.get(sessionId)
        if (!seen) {
          seen = new Set()
          seenBySession.set(sessionId, seen)
          if (seenBySession.size > 300) seenBySession.delete(seenBySession.keys().next().value)
        }
        const fresh = res.items.filter((it) => { const k = recallKey(it); return k && !seen.has(k) }).slice(0, cfg.recallLimit)
        if (!fresh.length) return decision
        const context = formatRecall(fresh, project, cfg.maxContext)
        if (!context || payload.signal?.aborted) return decision
        for (const it of fresh) {
          if (context.includes(it.id)) {
            seen.add(recallKey(it))
            if (seen.size > 600) seen.delete(seen.values().next().value)
          }
        }
        return {
          ...decision,
          messages: [
            ...decision.messages,
            { id: randomUUID(), role: 'user', content: [{ type: 'text', text: context }], source: SOURCE },
          ],
        }
      } catch {
        return decision
      }
    },
    { prepend: true },
  )

  // ── 对话记录：把每轮真实对话片段送回榫卯记忆库（幂等，失败落盘并退避重试）──────
  const push = (sid, entry) => {
    const arr = buffers.get(sid) ?? []
    arr.push(entry)
    buffers.set(sid, arr.length > MAX_BUFFER ? arr.slice(-MAX_BUFFER) : arr)
    persist()
  }

  const dropChunk = (sid, chunk) => {
    const sent = new Set(chunk.map((m) => m.id))
    const rest = (buffers.get(sid) ?? []).filter((m) => !sent.has(m.id))
    if (rest.length) buffers.set(sid, rest)
    else buffers.delete(sid)
    persist()
  }

  const flush = (sid, turn) => {
    const prev = flushing.get(sid) ?? Promise.resolve()
    const next = prev
      .then(async () => {
        // 一次回合结束把该会话积压的消息分批全部送完（主机离线/失败时停下来等退避重试）
        let limit = 100
        for (let guard = 0; guard < 400; guard += 1) {
          const chunk = (buffers.get(sid) ?? []).slice(0, limit)
          if (!chunk.length) {
            buffers.delete(sid)
            persist()
            return
          }
          const captureProject = projectFor(sid)
          const res = await postJson(
            '/api/memory/capture',
            {
              sessionId: sid,
              turn: turn ?? null,
              ...(captureProject ? { project: captureProject } : {}),
              messages: chunk.map((m) => ({ id: m.id, role: m.role, text: m.text, at: m.at, cwd: m.cwd })),
            },
            cfg.captureTimeoutMs,
          )
          if (res?.ok) {
            dropChunk(sid, chunk)
            limit = 100
            retryDelay = cfg.retryBaseMs
            continue
          }
          const status = Number(res?.__status ?? 0)
          if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
            // 参数被服务端永久拒绝（如单条过长/格式不符）：二分拆批定位毒消息，只丢坏的那条，不连累同批正常消息
            if (chunk.length > 1) {
              limit = Math.max(1, Math.ceil(chunk.length / 2))
              continue
            }
            dropChunk(sid, chunk)
            limit = 100
            continue
          }
          // 主机离线、超时或 5xx：保留缓冲（已落盘），按退避稍后重试
          scheduleRetry(retryDelay)
          retryDelay = Math.min(cfg.retryMaxMs, retryDelay * 2)
          return
        }
      })
      .catch(() => {})
    flushing.set(sid, next)
    return next
  }

  ctx.on('session/event', (session, event) => {
    try {
      const header = session?.header ?? {}
      if (header.origin === 'subagent' || !event) return
      const sid = session?.id ?? header.id
      if (!sid) return
      const data = event.data ?? {}
      const cwd = header.cwd ?? ''
      if (event.type === 'turn/start') {
        turns.set(sid, data.turn ?? null)
        return
      }
      if (event.type === 'user/message') {
        if (data.source?.kind !== 'user') return
        const text = textOf(data.content)
        if (text.trim()) push(sid, { id: data.id || randomUUID(), role: 'user', text: clip(text), at: atMs(event.time), cwd })
        return
      }
      if (event.type === 'assistant/message') {
        const message = data.message ?? {}
        const text = textOf(message.content)
        if (text.trim()) push(sid, { id: message.id || randomUUID(), role: 'assistant', text: clip(text), at: atMs(event.time), cwd })
        return
      }
      if (event.type === 'turn/end') {
        const turn = data.turn ?? turns.get(sid) ?? null
        turns.delete(sid)
        recalled.delete(`${sid}:${turn}`)
        void flush(sid, turn)
      }
    } catch {
      // 记录失败不影响会话
    }
  })

  // 启动时恢复上次未送达的对话并续传
  loadOutbox()
}
