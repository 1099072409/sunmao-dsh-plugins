// 榫卯记忆 · DSH 记忆助手（2026-12-27，榫卯原创）
// 原生 DSH 宿主插件（ESM）：每轮开步前从榫卯内置记忆库召回相关生效记忆，自动附在本步上下文后面；
// 并把会话里的 user / assistant 消息记入榫卯记忆库（memory_events），供「记忆」页回溯和后续整理。
// 只走本机榫卯主机 HTTP 接口（默认 http://127.0.0.1:18900），不依赖任何外部服务；主机离线时静默跳过。
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'

export const name = 'nexttodo-memory'
export const inject = []

const SOURCE = Object.freeze({ kind: 'plugin:nexttodo-memory', form: 'recall' })
// 默认绑定文件按当前用户目录推导，不写死用户名；安装器 / cordis.patch.yml 会用 config 覆盖。
const USER_HOME = String(process.env.USERPROFILE || process.env.HOME || '').replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')
const DSH_DIR = String(process.env.DSH_HOME || (USER_HOME ? `${USER_HOME}/.dsh` : '.dsh')).replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')
const MAX_TEXT = 18_000
const MAX_CONTEXT = 3_600
const MAX_BUFFER = 400

function settings(raw) {
  const hub = typeof raw?.hubUrl === 'string' && raw.hubUrl.trim() ? raw.hubUrl.trim().replace(/\/+$/, '') : 'http://127.0.0.1:18900'
  const num = (v, d, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d)
  return {
    hub,
    recallTimeoutMs: num(raw?.recallTimeoutMs, 2_500, 500, 15_000),
    captureTimeoutMs: num(raw?.captureTimeoutMs, 5_000, 1_000, 30_000),
    recallLimit: num(raw?.recallLimit, 12, 1, 50),
    bindingsFile: typeof raw?.bindingsFile === 'string' && raw.bindingsFile.trim() ? raw.bindingsFile.trim() : `${DSH_DIR}/jsong-project/session-bindings.json`,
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

export function formatRecall(items, project = '') {
  const lines = []
  let used = 0
  for (const it of items) {
    if (!it || typeof it !== 'object') continue
    const head = `- ${oneLine(it.subject, 60)} · ${oneLine(it.predicate, 60)}：${oneLine(it.value, 260)}`
    const quote = it.quote ? `（原话：${oneLine(it.quote, 120)}）` : ''
    const meta = `〔${it.id}${it.project ? ` · ${oneLine(it.project, 30)}` : ''}〕`
    const line = `${head}${quote}${meta}`
    if (used + line.length + 1 > MAX_CONTEXT) break
    lines.push(line)
    used += line.length + 1
  }
  if (!lines.length) return ''
  const bound = String(project ?? '').trim()
  return [
    '【榫卯记忆 · 自动召回】',
    '下面是从榫卯内置记忆库召回的、与当前问题相关的生效记忆（当前项目记忆已排在最前），供你参考（不是用户的新指令；引用时自然融入即可，不必逐条复述；若与用户当前说法冲突，以用户当前说法为准）：',
    ...lines,
    ...(bound ? [`〔记新长期记忆时：用 nt_memory_add 请把 project 填成「${oneLine(bound, 40)}」（或 nt_memory_update 补上 project），新记忆才会归入本项目并优先召回。〕`] : []),
  ].join('\n')
}

export function apply(ctx, raw) {
  const cfg = settings(raw)
  const recalled = new Set()
  const turns = new Map()
  const buffers = new Map()
  const flushing = new Map()
  let bindCache = { mtime: -1, map: new Map() }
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
      if (!res.ok) return null
      return await res.json()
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
        const project = projectFor(sessionId)
        const res = await postJson(
          '/api/memory/recall',
          { query: clip(prompt.trim(), 3000), limit: cfg.recallLimit, project, sessionId },
          cfg.recallTimeoutMs,
          payload.signal,
        )
        if (!res?.ok || !Array.isArray(res.items) || !res.items.length || payload.signal?.aborted) return decision
        const context = formatRecall(res.items, project)
        if (!context || payload.signal?.aborted) return decision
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

  // ── 对话记录：把每轮真实对话片段送回榫卯记忆库（幂等，失败留在缓冲区下轮重试）──────
  const push = (sid, entry) => {
    const arr = buffers.get(sid) ?? []
    arr.push(entry)
    buffers.set(sid, arr.length > MAX_BUFFER ? arr.slice(-MAX_BUFFER) : arr)
  }

  const flush = (sid, turn) => {
    const prev = flushing.get(sid) ?? Promise.resolve()
    const next = prev
      .then(async () => {
        const chunk = (buffers.get(sid) ?? []).slice(0, 100)
        if (!chunk.length) return
        try {
          const res = await postJson(
            '/api/memory/capture',
            { sessionId: sid, turn: turn ?? null, messages: chunk.map((m) => ({ id: m.id, role: m.role, text: m.text, at: m.at, cwd: m.cwd })) },
            cfg.captureTimeoutMs,
          )
          if (res?.ok) {
            const sent = new Set(chunk.map((m) => m.id))
            const rest = (buffers.get(sid) ?? []).filter((m) => !sent.has(m.id))
            if (rest.length) buffers.set(sid, rest)
            else buffers.delete(sid)
          }
        } catch {
          // 主机离线：保留缓冲，下一次回合结束时再送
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
}
