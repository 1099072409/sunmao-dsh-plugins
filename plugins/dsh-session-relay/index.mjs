// dsh-nexttodo-session-relay：榫卯「会话」页的 DSH 侧中继（DSH Host 插件，DSH 进程内运行）。
//
// 职责（Route B「Gateway 桥接」的另一端：榫卯 hub-server 是网关，这里是 DSH 侧的投递器）：
//   1. 轮询 <hub 数据根>/session-relay/outbox.jsonl，把还没投递的输入用 ctx.sessionController.prompt 递进目标会话
//      （mode: steer = 插话，queue = 排队），结果追加到 results.jsonl。
//   2. 同一发件箱里的 kind="select-model" 条目：调 ctx.sessionController.selectModel({sessionId, provider, model})
//      真正切换该会话的模型（成功/失败写回 results.jsonl，status: selected / rejected）。
//   3. 订阅 agent/assistant-stream（global），把思考帧（reasoning-delta → think）与可见文本帧（text-delta → text）
//      分别写进 stream.jsonl，榫卯轮询它 → 流式显示思考及输出（end 帧 completed）。
//   4. 把 ctx.llm 的可用模型目录写进 models.json（启动时 + 每 30 秒），榫卯「会话」页的模型下拉读它。
//   5. 每 3 秒写一次 heartbeat（relay.json），榫卯据此显示「中继在线」。
//
// 安装：把本文件放到 <DSH_HOME>/nexttodo-relay/index.mjs（默认 ~/.dsh），然后在
//       ~/.dsh/profiles/desktop/cordis.patch.yml 的 insert 列表里加一条 file:// 行（见 docs/v2/sessions-gateway.md）。
// 约定：named exports only（dsh 0.2.x）；任何 listener 必须自行 catch（未处理 rejection 会终止 dsh 进程）；
//       定时器必须 unref，否则阻止 DSH 退出。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const name = 'nexttodo-session-relay'

/** 只声明真正必需的服务：sessionController 投递输入/切模型，llm 读模型目录。 */
export const inject = ['sessionController', 'llm']

// 默认中继目录按当前用户目录推导（不写死某台机器）；安装器 / cordis.patch.yml 的 config.dir 会覆盖它。
const DEFAULT_RELAY_DIR = String(
  process.env.NEXTODO_RELAY_DIR ||
    join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'nexttodo-v2', 'session-relay'),
).replaceAll(String.fromCharCode(92), '/')

const DEFAULTS = Object.freeze({
  // 榫卯 hub-server 的数据根（--home）下的 session-relay 目录，可在 cordis.patch.yml 的 config.dir 覆盖。
  dir: DEFAULT_RELAY_DIR,
  intervalMs: 700,
  heartbeatMs: 3000,
  catalogMs: 30000,
})

function linesOf(file) {
  try {
    return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '')
  } catch {
    return []
  }
}

export function apply(ctx, raw) {
  const cfg = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : null) }
  try {
    mkdirSync(cfg.dir, { recursive: true })
  } catch {
    /* 目录建不了时后面 append 会失败但不该拖垮宿主 */
  }
  const outbox = join(cfg.dir, 'outbox.jsonl')
  const results = join(cfg.dir, 'results.jsonl')
  const stream = join(cfg.dir, 'stream.jsonl')
  const heartbeat = join(cfg.dir, 'relay.json')
  const catalog = join(cfg.dir, 'models.json')

  const append = (file, obj) => {
    try {
      appendFileSync(file, `${JSON.stringify(obj)}\n`)
    } catch {
      /* 写失败不抛 */
    }
  }

  // 已经处理过的条目 id（results 里有的），避免重启后重复投递 / 重复切模型。
  const done = new Set()
  for (const l of linesOf(results)) {
    try {
      const j = JSON.parse(l)
      if (j && typeof j.id === 'string') done.add(j.id)
    } catch {
      /* 坏行忽略 */
    }
  }

  let busy = false
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      for (const line of linesOf(outbox)) {
        let item
        try {
          item = JSON.parse(line)
        } catch {
          continue
        }
        if (!item || typeof item.id !== 'string' || done.has(item.id)) continue
        if (typeof item.sessionId !== 'string' || !item.sessionId) continue
        // 切模型：kind=select-model → sessionController.selectModel（真正写会话的模型选择）
        if (item.kind === 'select-model') {
          const provider = typeof item.provider === 'string' ? item.provider.trim() : ''
          const model = typeof item.model === 'string' ? item.model.trim() : ''
          if (!provider || !model) continue
          done.add(item.id)
          const base = { id: item.id, requestId: item.requestId || '', kind: 'select-model', sessionId: item.sessionId, provider, model }
          try {
            const res = await ctx.sessionController.selectModel({ sessionId: item.sessionId, provider, model })
            append(results, { ...base, status: 'selected', selected: res && res.selected ? res.selected : { provider, model }, at: Date.now() })
          } catch (error) {
            append(results, {
              ...base,
              status: 'rejected',
              at: Date.now(),
              error: String((error && error.message) || error).slice(0, 300),
            })
          }
          continue
        }
        if (typeof item.text !== 'string' || !item.text.trim()) continue
        done.add(item.id)
        const requestId = typeof item.requestId === 'string' && item.requestId ? item.requestId : `nt-${item.id}`
        const mode = item.mode === 'queue' ? 'queue' : 'steer'
        try {
          await ctx.sessionController.prompt(
            { content: [{ type: 'text', text: item.text }], requestId, sessionId: item.sessionId, mode },
            new AbortController().signal,
          )
          append(results, { id: item.id, sessionId: item.sessionId, status: 'accepted', mode, at: Date.now() })
        } catch (error) {
          append(results, {
            id: item.id,
            sessionId: item.sessionId,
            status: 'rejected',
            mode,
            at: Date.now(),
            error: String((error && error.message) || error).slice(0, 300),
          })
        }
      }
    } catch {
      /* 一轮失败下一轮再来 */
    } finally {
      busy = false
    }
  }

  const timer = setInterval(() => {
    void tick()
  }, cfg.intervalMs)
  if (typeof timer.unref === 'function') timer.unref()

  // 模型目录：ctx.llm.listProviders() → 每个提供方 listModels(provider)，摘要写 models.json。
  let catalogBusy = false
  const writeCatalog = async () => {
    if (catalogBusy) return
    catalogBusy = true
    try {
      const llm = ctx.llm
      if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return
      const providers = []
      for (const p of llm.listProviders() || []) {
        const id = p && typeof p.id === 'string' ? p.id : ''
        if (!id) continue
        let list = []
        try {
          list = await llm.listModels(id)
        } catch {
          list = []
        }
        const models = (Array.isArray(list) ? list : [])
          .filter((m) => m && typeof m.id === 'string' && m.id && typeof m.name === 'string' && m.name)
          .map((m) => ({
            id: m.id,
            name: m.name,
            ...(typeof m.description === 'string' && m.description ? { description: m.description } : {}),
            ...(m.badge ? { badge: m.badge } : {}),
          }))
        providers.push({ provider: id, displayName: typeof p.name === 'string' && p.name ? p.name : id, models })
      }
      writeFileSync(catalog, JSON.stringify({ at: Date.now(), providers }))
    } catch {
      /* 目录写失败不影响输入投递 */
    } finally {
      catalogBusy = false
    }
  }

  const beat = () => {
    try {
      writeFileSync(heartbeat, JSON.stringify({ pid: process.pid, at: Date.now(), v: 1 }))
    } catch {
      /* 心跳写失败忽略 */
    }
  }
  beat()
  const hb = setInterval(beat, cfg.heartbeatMs)
  if (typeof hb.unref === 'function') hb.unref()
  void writeCatalog()
  const catTimer = setInterval(() => {
    void writeCatalog()
  }, cfg.catalogMs)
  if (typeof catTimer.unref === 'function') catTimer.unref()

  ctx.effect(() => {
    const detach = ctx.on(
      'agent/assistant-stream',
      (payload) => {
        try {
          const rec = payload && typeof payload === 'object' ? payload : {}
          const agent = rec.agent && typeof rec.agent === 'object' ? rec.agent : {}
          const sess = agent.session && typeof agent.session === 'object' ? agent.session : {}
          const sessionId = typeof sess.id === 'string' ? sess.id : ''
          if (!sessionId) return
          const frame = rec.frame && typeof rec.frame === 'object' ? rec.frame : null
          if (!frame) return
          let text = ''
          let think = ''
          let completed = false
          if (frame.type === 'end') completed = true
          else if (frame.chunk && frame.chunk.type === 'text-delta' && typeof frame.chunk.text === 'string') text = frame.chunk.text
          else if (frame.chunk && frame.chunk.type === 'reasoning-delta' && typeof frame.chunk.text === 'string') think = frame.chunk.text
          else return
          append(stream, { sessionId, text, think, completed, at: Date.now() })
        } catch {
          /* listener 不得抛 */
        }
      },
      { global: true },
    )
    return () => {
      try {
        detach()
      } catch {
        /* ignore */
      }
    }
  })

  ctx.effect(() => () => {
    clearInterval(timer)
    clearInterval(hb)
    clearInterval(catTimer)
  })
}
