// 榫卯项目选择器 · 宿主半边（DSH 插件，取代 @local/dsh-jsong-project）
//
// 职责：
//   1. 项目目录以榫卯（NextTodo v2 主机，默认 http://127.0.0.1:18900）为主：读 /api/projects。
//      同时并上 JSONG 注册表（projects.json）里榫卯还没有的项目，方便老项目直接绑。
//   2. 会话级绑定不变：一个会话必须显式绑定一个项目（bindingsFile，与 wb-workflow 同读一份），
//      未绑定不注入任何项目记忆与任务树，没有全局回退。
//   3. 绑定即自动连接榫卯（不用提示词说「连接」）：按会话注册实例（kind=dsh, sessionRef=会话 id）
//      并 connect 到对应榫卯项目，之后每轮按节流续心跳/重连。
//   4. 绑定的项目若还不在榫卯里，自动在榫卯创建（POST /api/projects）；新建项目直接建在榫卯，
//      填了目录时同时建目录/记忆库并登记 JSONG 注册表（wb-workflow 记忆注入照旧按注册表解析目录）。
//
// 同步/落盘点：
//   <accountRoot>/.jsongai/projects.json               JSONG 注册表（目录/记忆库，兼容保留）
//   <accountRoot>/超长记忆/<项目名>/_index.md          按项目名组织的记忆库
//   <hubUrl>/api/projects                              榫卯项目（主）
//   <hubUrl>/api/instances + /connect + /heartbeat     会话实例与项目连接
import { readFile, writeFile, rename, mkdir, readdir, stat } from 'node:fs/promises'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { mountSnippets } from './snippets-host.js'

/** 运行时解析 dsh-tools 的 defineTool；解析不到就退化成轻量实现（与 jsong-project 同款，防止 import 静默失败）。 */
async function loadDefineTool() {
  try {
    const mod = await import('@deepseek-ai/dsh-tools')
    if (typeof mod.defineTool === 'function') return mod.defineTool
  } catch {
    // 解析不到就走下面的兜底
  }
  return null
}

function toJsonSchema(spec) {
  if (!spec || typeof spec !== 'object') return { type: 'object', properties: {} }
  if (spec.type === 'object' && spec.properties) return spec
  const properties = {}
  const required = []
  for (const [key, value] of Object.entries(spec)) {
    const { required: isRequired, ...rest } = value ?? {}
    properties[key] = rest
    if (isRequired === true) required.push(key)
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}) }
}

function fallbackDefineTool(options) {
  const parameters = toJsonSchema(options.parameters)
  const required = Array.isArray(parameters.required) ? parameters.required : []
  return {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      schema: options.output?.schema ?? { type: 'string' },
      render: (args, value) => options.output.render(args, value),
    },
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    async execute(args, exec) {
      const missing = required.filter((key) => args?.[key] === undefined || args?.[key] === '')
      if (missing.length) throw new Error(`${options.name}: 缺少参数 ${missing.join(', ')}`)
      return options.execute(args, exec)
    },
  }
}

export const name = 'nexttodo-project'
export const inject = ['webServer', 'tools']

const PREFIX = '/plugin/nexttodo-project'
const SOURCE = { kind: 'nexttodo-project' }

// 默认路径按当前用户目录推导（不写死某台机器的用户名）；安装器 / cordis.patch.yml 会用 config 覆盖。
const USER_HOME = String(process.env.USERPROFILE || process.env.HOME || '').replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')
const DSH_DIR = String(process.env.DSH_HOME || (USER_HOME ? `${USER_HOME}/.dsh` : '.dsh')).replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')
const ACCOUNT_ROOT = String(process.env.NEXTODO_ACCOUNT_ROOT || process.env.JSONG_ACCOUNT_ROOT || (USER_HOME ? `${USER_HOME}/.nexttodo` : '.nexttodo')).replaceAll(String.fromCharCode(92), '/').replace(/\/+$/, '')

const DEFAULTS = {
  // 榫卯主机（NextTodo v2 hub-server）
  hubUrl: 'http://127.0.0.1:18900',
  hubTimeoutMs: 2500,
  // 实例（会话在榫卯里的身份）：kind 固定 dsh，sessionRef = DSH 会话 id
  instanceKind: 'dsh',
  instanceNamePrefix: 'DSH 会话',
  // JSONG 注册表与记忆库（目录/记忆注入兼容，wb-workflow 同读绑定文件与注册表）
  accountRoot: ACCOUNT_ROOT,
  aiId: process.env.NEXTODO_AI_ID || 'dsh',
  injectContext: true,
  maxMemoryChars: 2200,
  bindingsFile: `${DSH_DIR}/jsong-project/session-bindings.json`,
  maxSessions: 60,
  // 工作目录命中已注册项目目录时自动绑定（关闭则只认显式绑定：面板 / chip / @项目名 / 工具）
  autoBindByCwd: false,
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const CONN_TTL_MS = 30_000

function norm(p) {
  return String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
}

function pathsOf(cfg) {
  const root = norm(cfg.accountRoot)
  return {
    root,
    registry: `${root}/.jsongai/projects.json`,
    memory: `${root}/超长记忆`,
  }
}

function hubBase(cfg) {
  let url = String(cfg.hubUrl ?? '').trim().replace(/\/+$/, '')
  if (url === '') url = DEFAULTS.hubUrl
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`
  return url
}

function stamp() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

// ---------------------------------------------------------------- 榫卯主机调用

/** 调榫卯主机 JSON 接口：非 2xx 抛出带主机错误信息的 Error。 */
function hubCall(cfg, pathname, options = {}) {
  const { method = 'GET', body, timeoutMs } = options
  return new Promise((resolve, reject) => {
    let url
    try {
      url = new URL(pathname, `${hubBase(cfg)}/`)
    } catch {
      reject(new Error(`榫卯主机地址不合法：${hubBase(cfg)}`))
      return
    }
    const lib = url.protocol === 'https:' ? https : http
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          accept: 'application/json',
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
        },
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let data = null
          try {
            data = text ? JSON.parse(text) : null
          } catch {
            data = null
          }
          const status = res.statusCode ?? 0
          if (status < 200 || status >= 300) {
            let msg = ''
            const field = data && data.error
            if (typeof field === 'string') msg = field
            else if (field && typeof field === 'object') msg = field.message ?? field.code ?? JSON.stringify(field)
            else if (data && typeof data.message === 'string') msg = data.message
            reject(new Error(msg || `榫卯返回 HTTP ${status}`))
            return
          }
          resolve(data)
        })
      },
    )
    req.setTimeout(timeoutMs ?? cfg.hubTimeoutMs ?? DEFAULTS.hubTimeoutMs, () => {
      req.destroy(new Error(`榫卯主机响应超时：${hubBase(cfg)}`))
    })
    req.on('error', (error) => reject(new Error(`连不上榫卯主机 ${hubBase(cfg)}：${error?.message ?? error}`)))
    if (payload) req.write(payload)
    req.end()
  })
}

async function hubProjects(cfg) {
  const res = await hubCall(cfg, '/api/projects', { timeoutMs: Math.min(cfg.hubTimeoutMs ?? 1500, 1500) })
  return Array.isArray(res?.projects) ? res.projects : []
}

/** 用户在榫卯里删除过的项目名（删除墓碑）：自动补建要跳过它们，避免删完又被插件建回来。 */
async function hubDeletedProjects(cfg) {
  try {
    const res = await hubCall(cfg, '/api/projects/deleted', { timeoutMs: Math.min(cfg.hubTimeoutMs ?? 1500, 1500) })
    return new Set((Array.isArray(res?.names) ? res.names : []).map((n) => String(n ?? '').trim().toLowerCase()).filter(Boolean))
  } catch {
    return new Set()
  }
}

async function hubInstances(cfg) {
  const res = await hubCall(cfg, '/api/instances?includeHidden=1', { timeoutMs: Math.min(cfg.hubTimeoutMs ?? 1500, 1500) })
  return Array.isArray(res?.instances) ? res.instances : []
}

/** 在榫卯里找同名项目；没有就建（POST /api/projects，默认非代码项目，不碰 GitHub）。
 *  `allowDeleted` 仅给用户显式「新建项目」用：同名项目刚被删过也允许重建；自动补建绝不建回已删除的项目。 */
async function ensureHubProject(cfg, name, description, opts = {}) {
  const list = await hubProjects(cfg)
  const lowered = name.toLowerCase()
  const found = list.find((p) => p?.name === name) ?? list.find((p) => String(p?.name ?? '').toLowerCase() === lowered)
  if (found) return { project: found, created: false }
  if (!opts.allowDeleted) {
    const deleted = await hubDeletedProjects(cfg)
    if (deleted.has(String(name).trim().toLowerCase())) {
      throw new Error(`项目「${name}」已在榫卯里被删除；不会自动重建，如需重建请在榫卯项目页点「新建项目」`)
    }
  }
  const res = await hubCall(cfg, '/api/projects', {
    method: 'POST',
    body: { name, description: description ?? '', ...(opts.allowDeleted ? { allowDeleted: true } : {}) },
    timeoutMs: Math.max(cfg.hubTimeoutMs ?? 2500, 8000),
  })
  const project = res?.project
  if (!project?.id) throw new Error('榫卯没有返回新项目（POST /api/projects 响应缺 project.id）')
  return { project, created: true }
}

/**
 * 把会话绑定里「还没进榫卯」的既有项目补建到榫卯（项目以榫卯为主）。
 * 只补真实存在的：JSONG 注册表里有，或 `超长记忆/<名>` 目录存在；榫卯已有同名（不分大小写）跳过。
 * 用于老会话绑定（旧插件只记名字没建榫卯项目）：补齐后榫卯项目页 / 知识库项目下拉才是全部会话绑定项目。
 */
export async function syncBoundProjects(cfgInput) {
  const cfg = { ...DEFAULTS, ...(cfgInput ?? {}) }
  const p = pathsOf(cfg)
  let bindings = new Map()
  try {
    const parsed = JSON.parse(await readFile(cfg.bindingsFile, 'utf8'))
    bindings = new Map(
      Object.entries(parsed?.bindings ?? {}).filter(([id, name]) => typeof id === 'string' && id !== '' && typeof name === 'string' && name.trim() !== ''),
    )
  } catch {
    // 没有绑定文件：没有要补的项目
  }
  const names = [...new Set([...bindings.values()].map((v) => v.trim()).filter(Boolean))]
  if (names.length === 0) return { created: [], skipped: [], failed: [], total: 0 }
  const reg = await readRegistry(p.registry).catch(() => ({ projects: [], current: {} }))
  const pathByName = new Map(reg.projects.map((item) => [item.name, norm(item.path)]))
  let hubList
  try {
    hubList = await hubProjects(cfg)
  } catch (error) {
    return { created: [], skipped: [], failed: [], total: names.length, error: error?.message ?? String(error) }
  }
  const have = new Set(hubList.map((h) => String(h?.name ?? '').toLowerCase()))
  const deleted = await hubDeletedProjects(cfg)
  const created = []
  const skipped = []
  const failed = []
  for (const name of names) {
    if (have.has(name.toLowerCase())) {
      skipped.push(name)
      continue
    }
    if (deleted.has(name.trim().toLowerCase())) {
      // 用户在榫卯里明确删掉的项目不自动建回来（显式新建同名项目会清掉墓碑）。
      skipped.push(name)
      continue
    }
    const inReg = reg.projects.some((item) => item.name === name)
    const dir = `${p.memory}/${name}`
    const hasDir = await pathExists(dir)
    if (!inReg && !hasDir) {
      skipped.push(name)
      continue
    }
    const description = inReg ? `JSONG 项目目录：${pathByName.get(name) || '（未登记）'}` : `JSONG 记忆库：${dir}`
    try {
      const res = await hubCall(cfg, '/api/projects', {
        method: 'POST',
        body: { name, description },
        timeoutMs: Math.max(cfg.hubTimeoutMs ?? 2500, 8000),
      })
      if (!res?.project?.id) throw new Error('POST /api/projects 响应缺 project.id')
      have.add(name.toLowerCase())
      created.push({ name, id: res.project.id })
    } catch (error) {
      failed.push({ name, error: error?.message ?? String(error) })
    }
  }
  return { created, skipped, failed, total: names.length }
}

/** 注册（或复用）本会话的 DSH 实例，并 connect 到项目；同时发一次心跳。 */
async function connectSession(cfg, sessionId, hubProjectId) {
  const kind = cfg.instanceKind || 'dsh'
  const instName = `${cfg.instanceNamePrefix || 'DSH 会话'} ${String(sessionId).slice(0, 8)}`
  const inst = await hubCall(cfg, '/api/instances', {
    method: 'POST',
    body: { kind, name: instName, sessionRef: sessionId, capabilities: ['dsh', 'nexttodo-project'] },
    timeoutMs: Math.max(cfg.hubTimeoutMs ?? 2500, 4000),
  })
  const instanceId = inst?.id
  if (!instanceId) throw new Error('榫卯没有返回实例 id（POST /api/instances 响应缺 id）')
  if (inst.projectId !== hubProjectId) {
    await hubCall(cfg, `/api/instances/${encodeURIComponent(instanceId)}/connect`, {
      method: 'POST',
      body: { projectId: hubProjectId },
    })
  }
  await hubCall(cfg, `/api/instances/${encodeURIComponent(instanceId)}/heartbeat`, {
    method: 'POST',
    body: { status: 'online_idle', projectId: hubProjectId },
  })
  return { instanceId, name: inst.name || instName, status: 'online_idle' }
}

async function disconnectSession(cfg, sessionId) {
  const list = await hubInstances(cfg)
  const inst = list.find((i) => i?.sessionRef === sessionId && i?.kind === (cfg.instanceKind || 'dsh'))
  if (!inst?.id) return false
  await hubCall(cfg, `/api/instances/${encodeURIComponent(inst.id)}/disconnect`, { method: 'POST' })
  return true
}

// ---------------------------------------------------------------- 改名辅助

/** 新项目名会直接当目录名用：拒绝空名、. / .. / 尾部点号、路径分隔符、Windows 保留字符与控制字符。 */
function validateProjectName(raw) {
  const name = String(raw ?? '').trim()
  if (name === '') throw new Error('项目名不能为空')
  if (name === '.' || name === '..' || name.endsWith('.')) throw new Error(`项目名不合法（不能是 . 或 ..，也不能以点号结尾）：${name}`)
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) throw new Error(`项目名不合法（不能含路径分隔符或 Windows 保留字符）：${name}`)
  return name
}

async function pathExists(p) {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

/**
 * JSONG 侧改名：超长记忆目录搬家 + 注册表条目改 name（保留 path 与时间戳）。
 * 先验冲突再动手；榫卯主机已联动时这里是空操作（旧项已不存在）。
 */
async function renameLocalStores(cfg, from, to) {
  const p = pathsOf(cfg)
  const reg = await readRegistry(p.registry)
  const entry = reg.projects.find((item) => item.name === from)
  const lowered = to.toLowerCase()
  const clash = reg.projects.find((item) => item.name !== from && item.name.toLowerCase() === lowered)
  const oldDir = `${p.memory}/${from}`
  const newDir = `${p.memory}/${to}`
  const samePath = oldDir.toLowerCase() === newDir.toLowerCase()
  const oldExists = await pathExists(oldDir)
  const newExists = await pathExists(newDir)
  if (entry && clash) throw new Error(`JSONG 注册表里已有同名项目「${clash.name}」，换个名字`)
  if (oldExists && !samePath && newExists) throw new Error(`超长记忆目录已存在同名项目：${newDir}，换个名字`)
  let memoryDir = false
  let registry = false
  if (oldExists) {
    await rename(oldDir, newDir)
    memoryDir = true
  }
  if (entry) {
    entry.name = to
    await writeJson(p.registry, reg)
    registry = true
  }
  return { registry, memoryDir }
}

// ---------------------------------------------------------------- 注册表读写（JSONG projects.json）

let ioQueue = Promise.resolve()

function serialize(task) {
  const run = ioQueue.then(task, task)
  ioQueue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

async function readRegistry(file) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return {
      projects: Array.isArray(parsed?.projects) ? parsed.projects.filter((p) => p && typeof p.name === 'string') : [],
      current: parsed?.current && typeof parsed.current === 'object' ? parsed.current : {},
    }
  } catch (error) {
    if (error?.code === 'ENOENT') return { projects: [], current: {} }
    throw new Error(`读不了项目注册表 ${file}：${error?.message ?? error}`)
  }
}

async function writeJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await rename(tmp, file)
}

function findByKey(reg, key) {
  const raw = String(key ?? '').trim()
  if (raw === '') return undefined
  const lowered = raw.toLowerCase()
  return (
    reg.projects.find((p) => p.name === raw) ??
    reg.projects.find((p) => norm(p.path).toLowerCase() === norm(raw).toLowerCase()) ??
    reg.projects.find((p) => p.name.toLowerCase() === lowered)
  )
}

// ---------------------------------------------------------------- 会话绑定（文件是事实源）

function createBindState(cfg) {
  const state = {
    mtime: -1,
    bindings: new Map(),
    sessions: new Map(),
    dirty: false,
    deleted: new Set(),
  }
  const snapshotFile = `${cfg.bindingsFile}.known-good.json`

  async function read() {
    const bindings = new Map()
    const sessions = new Map()
    let mtime = -1
    try {
      mtime = (await stat(cfg.bindingsFile)).mtimeMs
    } catch {
      // 文件还不存在：空状态
    }
    try {
      const parsed = JSON.parse(await readFile(cfg.bindingsFile, 'utf8'))
      for (const [id, name] of Object.entries(parsed?.bindings ?? {})) {
        if (typeof id === 'string' && typeof name === 'string' && id !== '') bindings.set(id, name)
      }
      for (const [id, info] of Object.entries(parsed?.sessions ?? {})) {
        if (typeof id === 'string' && id !== '' && info && typeof info === 'object') {
          sessions.set(id, {
            workspace: typeof info.workspace === 'string' ? info.workspace : '',
            lastActive: typeof info.lastActive === 'number' ? info.lastActive : 0,
            title: typeof info.title === 'string' ? info.title : '',
          })
        }
      }
    } catch {
      // 文件损坏时按空表处理，下一次 dirty 落盘会覆盖修正
    }
    try {
      const snap = JSON.parse(await readFile(snapshotFile, 'utf8'))
      for (const [id, name] of Object.entries(snap?.bindings ?? {})) {
        if (typeof id === 'string' && id !== '' && typeof name === 'string' && !bindings.has(id)) {
          bindings.set(id, name)
        }
      }
      for (const [id, info] of Object.entries(snap?.sessions ?? {})) {
        if (!sessions.has(id) && info && typeof info === 'object') sessions.set(id, info)
      }
    } catch {
      // 没有副本或副本损坏：按磁盘现状继续
    }
    return { bindings, sessions, mtime }
  }

  async function load() {
    const fresh = await read()
    state.bindings = fresh.bindings
    state.sessions = fresh.sessions
    state.mtime = fresh.mtime
    state.dirty = false
  }

  async function persist() {
    if (!state.dirty) return
    for (const [id, name] of (await read()).bindings) {
      if (!state.deleted.has(id) && !state.bindings.has(id)) state.bindings.set(id, name)
    }
    const data = {
      version: 1,
      bindings: Object.fromEntries(state.bindings),
      sessions: Object.fromEntries(
        [...state.sessions.entries()]
          .sort((a, b) => (b[1].lastActive ?? 0) - (a[1].lastActive ?? 0))
          .slice(0, cfg.maxSessions)
          .map(([id, info]) => [id, info]),
      ),
    }
    state.dirty = false
    state.deleted.clear()
    await writeJson(snapshotFile, data).catch(() => undefined)
    await writeJson(cfg.bindingsFile, data)
    try {
      state.mtime = (await stat(cfg.bindingsFile)).mtimeMs
    } catch {
      // 写完读不到 mtime 无所谓，下次 load 会重读
    }
  }

  return { state, load, persist, read }
}

function sessionIdOfAgent(agent) {
  const session = agent?.session
  const header = session?.header ?? {}
  return header.id ?? session?.id ?? ''
}

// 会话标题：取用户消息里第一行有信息量的文本（跳过【协议头】与空行），供面板辨认会话。
function titleFromDecision(decision) {
  const own = (Array.isArray(decision?.messages) ? decision.messages : []).filter((m) => m?.source?.kind === 'user')
  for (let i = own.length - 1; i >= 0; i--) {
    const text = String(
      own[i]?.content
        ?.filter?.((b) => b?.type === 'text')
        .map((b) => b.text)
        .join('\n') ?? '',
    )
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (t === '' || t.startsWith('【')) continue
      return t.length > 30 ? `${t.slice(0, 30)}…` : t
    }
  }
  return ''
}

// ---------------------------------------------------------------- 项目描述（榫卯 + JSONG 注册表合并）

async function memoryInfo(cfg, projectName) {
  const dir = `${pathsOf(cfg).memory}/${projectName}`
  const index = `${dir}/_index.md`
  const info = { dir, index: false, bytes: 0, entries: 0, compaction: 0 }
  try {
    info.bytes = (await stat(index)).size
    info.index = true
  } catch {
    return info
  }
  try {
    const files = await readdir(dir)
    info.entries = files.filter((f) => f.endsWith('.md') && f !== '_index.md').length
  } catch {
    // 只有索引没有记忆文件也算有记忆库。
  }
  try {
    const arch = await readdir(`${dir}/_compaction`)
    info.compaction = arch.filter((f) => /\.md$/i.test(f) && f !== 'INDEX.md').length
  } catch {
    // 没压缩过就没有 _compaction 目录。
  }
  return info
}

function emptyTree() {
  return { exists: false, revision: 0, goal: '', doing: 0, done: 0, todo: 0, blocked: 0, dead: 0, focus: '' }
}

async function treeInfo(projectPath) {
  const file = `${norm(projectPath)}/.jsongai/task-tree.json`
  const info = emptyTree()
  let tree
  try {
    tree = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return info
  }
  info.exists = true
  info.revision = typeof tree?.revision === 'number' ? tree.revision : 0
  info.goal = typeof tree?.goal?.text === 'string' ? tree.goal.text : typeof tree?.goal === 'string' ? tree.goal : ''
  info.focus = typeof tree?.focus_node_id === 'string' ? tree.focus_node_id : ''
  const walk = (nodes) => {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      const status = node?.status
      if (status in info) info[status] += 1
      walk(node?.children)
    }
  }
  walk(tree?.nodes)
  return info
}

async function describe(cfg, project, hub) {
  const p = norm(project?.path)
  return {
    id: hub?.id ?? `jsong:${project.name}`,
    name: project.name,
    hubId: hub?.id ?? null,
    inHub: Boolean(hub),
    kind: hub?.kind ?? 'noncode',
    description: hub?.description ?? '',
    taskCount: Number(hub?.taskCount ?? 0),
    activeTaskCount: Number(hub?.activeTaskCount ?? 0),
    updatedAt: hub?.updatedAt ?? null,
    path: p,
    created_at: project.created_at ?? '',
    last_opened: project.last_opened ?? '',
    memory: await memoryInfo(cfg, project.name),
    tree: p ? await treeInfo(p) : emptyTree(),
  }
}

/** 合并目录：榫卯项目在前（最近更新优先），JSONG 注册表里独有的项目排后（绑定时自动在榫卯创建）。 */
async function buildCatalog(cfg) {
  const p = pathsOf(cfg)
  const reg = await readRegistry(p.registry)
  let hubList = []
  let hubError = ''
  try {
    hubList = await hubProjects(cfg)
  } catch (error) {
    hubError = error?.message ?? String(error)
  }
  const jsonByName = new Map(reg.projects.map((j) => [j.name, j]))
  const seen = new Set()
  const projects = []
  const hubs = [...hubList].filter(Boolean).sort((a, b) => String(b?.updatedAt ?? '').localeCompare(String(a?.updatedAt ?? '')))
  for (const h of hubs) {
    if (typeof h.name !== 'string' || h.name === '' || seen.has(h.name)) continue
    seen.add(h.name)
    const j = jsonByName.get(h.name)
    projects.push(
      await describe(cfg, { name: h.name, path: j ? j.path : '', created_at: j?.created_at ?? h.updatedAt, last_opened: j?.last_opened ?? '' }, h),
    )
  }
  for (const j of reg.projects) {
    if (seen.has(j.name)) continue
    projects.push(await describe(cfg, j, null))
  }
  return {
    projects,
    hub: { url: hubBase(cfg), online: hubError === '', error: hubError },
    registry: p.registry,
    memoryRoot: p.memory,
  }
}

/** 按「项目名 / 榫卯项目 id / 目录」在合并目录里找目标：先榫卯，再 JSONG 注册表。 */
async function findTarget(cfg, reg, key, hubListMaybe) {
  const raw = String(key ?? '').trim()
  if (raw === '') return null
  let hubList = hubListMaybe
  if (!hubList) {
    try {
      hubList = await hubProjects(cfg)
    } catch {
      hubList = []
    }
  }
  const lowered = raw.toLowerCase()
  const h =
    hubList.find((p) => p?.name === raw) ??
    hubList.find((p) => p?.id === raw) ??
    hubList.find((p) => String(p?.name ?? '').toLowerCase() === lowered)
  if (h) {
    const j = reg.projects.find((p) => p.name === h.name)
    return { name: h.name, path: j ? norm(j.path) : '', hub: h }
  }
  const j = findByKey(reg, raw)
  if (j) return { name: j.name, path: norm(j.path), hub: null }
  return null
}

// ---------------------------------------------------------------- 注入文本

/** 从 _index.md 抽出「重点文件路径」与「踩坑记录」两个区块，其余不要。 */
function pickSections(text, wanted) {
  const out = []
  let current = ''
  let buffer = []
  const flush = () => {
    if (current && wanted.some((w) => current.includes(w))) {
      const body = buffer.join('\n').trim()
      if (body !== '') out.push(`## ${current}\n${body}`)
    }
    buffer = []
  }
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const heading = /^#{1,4}\s+(.*)$/.exec(line)
    if (heading) {
      flush()
      current = heading[1].trim()
      continue
    }
    buffer.push(line)
  }
  flush()
  return out.join('\n\n')
}

function trimTo(text, limit) {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n[...已截断，完整内容用 Read 打开 _index.md]`
}

const UNBOUND_HINT =
  '本会话未绑定任何项目：不注入项目记忆库，也不注入任务树；这不影响正常工作，按用户指令直接执行即可。需要项目记忆/任务树时，可在侧边栏「项目」面板的「会话绑定」区绑定，或让模型调 nexttodo_project_select（绑定即自动连接榫卯）。'

function hubConnLine(conn) {
  if (conn?.ok) return `榫卯项目已自动连接（项目 ${conn.projectId} · 实例 ${conn.instanceId}）`
  return `榫卯暂未连接（${conn?.error || '主机不可达'}）；绑定保留，主机恢复后自动重连`
}

// ── Agent 协作规范注入（2026-12-28）：任务卡 / 待办 / 功能画布展示 ──
// 规范正文由榫卯主机 /api/projects/:pid/agent-guide 统一提供（与 MCP nt_project_audit、docs/v2/agent-collaboration.md 同源）。
// 首轮（或换项目后）注入完整规范；之后每轮注入一行要点 + 项目体检摘要（带项目 id 的 issues 前 2 条），引导 agent 自己补齐。
const COLLAB_DOC_PATH = 'A:/Workbuddy/10_projects/nexttodo/docs/v2/agent-collaboration.md'
const COLLAB_REMINDER =
  '【榫卯协作】只补相关高价值更新：待办先查重→子项单独建→写前锁/完成；改代码同步运行图（真实链路、绑代码、layer 分层排版、导览）；结论进知识库与记忆（project=当前项目名）；无变化不反复读同一工具。'
const COLLAB_FALLBACK_RULES =
  '【榫卯协作规范】待办：先查重再 nt_task_create（描述=背景/验收/不做，子项用 nt_subitem_add 单独建）；写前 nt_lock、完成 nt_done，doing≤5。画布：只画真实运行链 nt:entry→nt:iface→nt:fn/nt:mod→nt:store/nt:out，入口/接口/函数绑真实代码，http 边带 meta.method/path，按 layer L0–L6 分带排版，改代码同步图与导览（8–12 站）。知识库：先查重再 nt_canvas_add_doc / nt_canvas_update_doc；记忆：长期结论用 nt_memory_add（project=当前项目名，不确定 proposed:true），整理用 nt_memory_pending → nt_memory_consolidate。'
const COLLAB_REMINDER_EVERY = 8
const COLLAB_CLEAN_NUDGE_EVERY = 20
const collabGuideCache = new Map()
// 每会话：上次体检指纹 / 上次注入轮次（只注入「首轮 + 体检变化 + 稀疏提醒」，稳态 0 额外 token）
const collabFingerprintBySession = new Map()
const collabTurnBySession = new Map()
function capMap(map, key, val, cap = 800) {
  map.set(key, val)
  if (map.size > cap) map.delete(map.keys().next().value)
}
function guideFingerprint(guide) {
  if (!guide) return 'nohub'
  const sm = guide.summary || {}
  const top = (Array.isArray(guide.topIssues) ? guide.topIssues : [])
    .slice(0, 3)
    .map((it) => `${it?.severity || ''}:${it?.code || ''}:${it?.targetId || ''}`)
    .join('|')
  return `${guide.guideVersion || ''}:${guide.health || ''}:${sm.issueTotal ?? 0}:${sm.warnCount ?? 0}:${sm.infoCount ?? 0}:${top}`
}

/** 拉取协作规范/体检（brief=true 取精简版）；失败返回 null（不拖慢/拖垮注入）。 */
async function fetchAgentGuide(cfg, projectId, brief) {
  if (!projectId) return null
  const key = `${projectId}:${brief ? 'b' : 'f'}`
  const now = Date.now()
  const hit = collabGuideCache.get(key)
  if (hit && now - hit.at < (brief ? 12_000 : 60_000)) return hit.data
  try {
    const url = `/api/projects/${encodeURIComponent(projectId)}/agent-guide${brief ? '?brief=1' : ''}`
    const data = await hubCall(cfg, url, { timeoutMs: Math.min(cfg.hubTimeoutMs ?? DEFAULTS.hubTimeoutMs, 1200) })
    collabGuideCache.set(key, { at: now, data })
    if (collabGuideCache.size > 80) collabGuideCache.delete(collabGuideCache.keys().next().value)
    return data
  } catch {
    return null
  }
}

function formatCollabEssentials(guide) {
  const c = guide?.contract
  const essentials = Array.isArray(guide?.essentials) ? guide.essentials : Array.isArray(c?.essentials) ? c.essentials : []
  if (!essentials.length) return ''
  const ver = guide?.guideVersion || c?.version || '?'
  return [`【榫卯协作规范 v${ver}｜待办 · 画布排版 · 知识库 · 记忆】`, ...essentials.map((r) => `- ${r}`)].join('\n')
}

function clipText(text, n) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}

function formatAuditBrief(brief) {
  if (!brief) return ''
  const sm = brief.summary || {}
  const total = Number(sm.issueTotal ?? 0)
  const lines = [`【项目体检·${brief.health || '?'}】${sm.headline || `告警 ${sm.warnCount ?? 0} / 提示 ${sm.infoCount ?? 0}`}`]
  if (total === 0) {
    lines.push('体检干净：保持任务卡/子项与运行图、导览同步即可')
    return lines.join('\n')
  }
  const top = Array.isArray(brief.topIssues) ? brief.topIssues.slice(0, 2) : []
  for (const it of top) {
    const target = it.targetId ? ` @${it.targetId}` : ''
    lines.push(`- [${it.severity || 'info'}] ${it.code}${target}：${clipText(it.message, 46)} → ${it.tool || 'nt_project_audit'}`)
  }
  if (total > top.length) lines.push(`- 另有 ${total - top.length} 条，全量清单与规范用 nt_project_audit(projectId)`)
  return lines.join('\n')
}

async function buildCollabBlock(cfg, conn, detailed, sessionId, turn) {
  const sid = String(sessionId || '')
  const tn = Number(turn) || 0
  if (!conn?.ok) {
    // 离线只提示一次（首轮或在线→离线变化）；之后不每轮重复占 token
    const offlineKey = 'offline'
    if (!detailed && collabFingerprintBySession.get(sid) === offlineKey) return ''
    capMap(collabFingerprintBySession, sid, offlineKey)
    capMap(collabTurnBySession, sid, tn)
    return detailed
      ? '【榫卯协作】榫卯暂未连接；恢复后先调 nt_project_audit(projectId) 体检，再按 issues 补齐待办/画布/知识库/记忆。'
      : ''
  }
  const projectId = conn.projectId || ''
  const brief = await fetchAgentGuide(cfg, projectId, true)
  const fp = guideFingerprint(brief)
  const prev = collabFingerprintBySession.get(sid)
  const prevTurn = collabTurnBySession.get(sid)
  const total = Number(brief?.summary?.issueTotal ?? 0)
  const ago = prevTurn === undefined ? 999 : tn - prevTurn
  if (detailed) {
    const parts = [formatCollabEssentials(brief) || COLLAB_FALLBACK_RULES]
    const audit = formatAuditBrief(brief)
    if (audit) parts.push(audit)
    parts.push(`细则：Read ${COLLAB_DOC_PATH}；或 nt_project_audit(projectId, full:true)（默认精简省 token）`)
    capMap(collabFingerprintBySession, sid, fp)
    capMap(collabTurnBySession, sid, tn)
    return parts.join('\n')
  }
  const changed = fp !== prev
  const dueReminder = total > 0 && ago >= COLLAB_REMINDER_EVERY
  const dueClean = total === 0 && ago >= COLLAB_CLEAN_NUDGE_EVERY
  // 稳态（体检没变化、无未处理 issues）完全不注入
  if (!changed && !dueReminder && !dueClean) return ''
  capMap(collabFingerprintBySession, sid, fp)
  capMap(collabTurnBySession, sid, tn)
  if (changed) {
    const audit = formatAuditBrief(brief)
    return audit || COLLAB_REMINDER
  }
  if (dueReminder) {
    return `【项目体检·${brief?.health || '?'}】仍有 ${total} 条待补（warn ${brief?.summary?.warnCount ?? 0}/info ${brief?.summary?.infoCount ?? 0}）；收尾前 nt_project_audit(projectId) 处理并回写待办/画布/知识库/记忆。`
  }
  return COLLAB_REMINDER
}

function projectMarker(cfg, current, conn) {
  if (!current) return `【当前项目：未绑定】${UNBOUND_HINT}`
  const p = pathsOf(cfg)
  const dir = current.path || '（无本地目录）'
  const tree = current.path ? `${current.path}/.jsongai/task-tree.json` : '（无）'
  return `【当前项目：${current.name}（本会话绑定）】目录 ${dir}；记忆库 ${p.memory}/${current.name}；任务树 ${tree}。${hubConnLine(conn)}。项目摘要与记忆索引见本轮「超长记忆」段落。`
}

async function buildProjectSection(cfg, current, conn) {
  const p = pathsOf(cfg)
  if (!current) {
    return `【当前项目：未绑定】${UNBOUND_HINT}\n- JSONG 注册表：${p.registry}\n- 记忆库根目录：${p.memory}\n- 榫卯主机：${hubBase(cfg)}`
  }
  const mem = await memoryInfo(cfg, current.name)
  const tree = current.path ? await treeInfo(current.path) : emptyTree()
  const lines = [
    `【当前项目：${current.name}（本会话绑定）】`,
    `- 榫卯：${hubConnLine(conn)}`,
    `- 项目目录：${current.path || '（无本地目录，仅榫卯项目）'}`,
    `- 记忆库：${mem.dir}（${mem.index ? `索引 ${mem.bytes} 字节 / ${mem.entries} 条记忆` : '尚无 _index.md'}）`,
  ]

  if (mem.index) {
    let indexText = ''
    try {
      indexText = await readFile(`${mem.dir}/_index.md`, 'utf8')
    } catch {
      indexText = ''
    }
    const sections = pickSections(indexText, ['重点文件路径', '踩坑记录', '踩坑'])
    if (sections !== '') lines.push(trimTo(sections, cfg.maxMemoryChars))
    lines.push(
      `记忆写回规则：新结论写「${mem.dir}/YYYYMMDD_HHMMSS_标题.md」，并同步更新「${mem.dir}/_index.md」的重点文件路径 / 对话目录 / 踩坑记录三区。`,
    )
  }

  if (tree.exists) {
    const total = tree.doing + tree.done + tree.todo + tree.blocked + tree.dead
    lines.push(
      `- 总任务树：rev ${tree.revision}，${total} 个节点（doing ${tree.doing} / todo ${tree.todo} / done ${tree.done} / blocked ${tree.blocked} / dead ${tree.dead}）` +
        `${tree.focus ? `，焦点 ${tree.focus}` : ''}` +
        `\n  树文件：${current.path}/.jsongai/task-tree.json（读写一律用任务树写入工具，不要手改 JSON）`,
    )
    if (tree.goal) lines.push(`  最终目标：${tree.goal}`)
  } else if (current.path) {
    lines.push(`- 总任务树：未建立（项目级工作应先建树）`)
  }

  return lines.join('\n')
}

// ---------------------------------------------------------------- HTTP 路由辅助

function isLocalRequest(request) {
  const origin = request.headers.origin
  if (origin === undefined) return true
  try {
    return LOCAL_HOSTS.has(new URL(origin).hostname)
  } catch {
    return false
  }
}

async function readJsonBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

// ---------------------------------------------------------------- 工具

const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: value }],
}

function registerTools(ctx, cfg, defineTool, binds, shared) {
  ctx.effect(
    () =>
      ctx.tools.register(
        defineTool({
          name: 'nexttodo_project_list',
          description:
            '列出榫卯（NextTodo）里的项目、本会话绑定的项目与榫卯连接状态（并附 JSONG 注册表里尚未进榫卯的老项目及记忆库/任务树状态）。要确认「现在在哪个项目里」时先看这个。',
          parameters: {},
          output: TEXT_OUTPUT,
          async execute(_args, exec) {
            await serialize(async () => {
              await binds.load()
              await shared.applyRenameJournal()
            }).catch(() => undefined)
            await shared.syncBound(30_000)
            const fresh = await binds.read()
            const sessionId = sessionIdOfAgent(exec?.agent)
            const boundName = sessionId !== '' ? fresh.bindings.get(sessionId) ?? '' : ''
            const catalog = await buildCatalog(cfg)
            let conn = sessionId !== '' ? shared.connCache.get(sessionId) : null
            if (sessionId !== '' && boundName !== '') {
              conn = await shared.connectBound(sessionId, boundName, null)
            }
            const rows = catalog.projects.map((info) => {
              const marks = []
              if (boundName !== '' && boundName === info.name) marks.push('← 本会话绑定')
              const hub = info.inHub ? `榫卯项目 ${info.hubId}（任务 ${info.taskCount} / 未完成 ${info.activeTaskCount}）` : '未进榫卯（绑定/连接时自动创建）'
              const mem = info.memory.index ? `${info.memory.entries} 条记忆` : '无记忆库'
              const tree = info.tree.exists ? `任务树 rev ${info.tree.revision}` : '无任务树'
              return `- ${info.name}${marks.length ? ` ${marks.join(' ')}` : ''}\n  ${hub}\n  ${info.path || '（无本地目录）'}\n  ${mem} · ${tree}`
            })
            const hubState = catalog.hub.online ? `在线（${catalog.hub.url}）` : `离线（${catalog.hub.url}：${catalog.hub.error}）`
            return [
              `榫卯主机：${hubState}`,
              `JSONG 注册表：${catalog.registry}`,
              `本会话绑定：${boundName !== '' ? boundName : '（未绑定——未绑定会话不注入任何项目记忆与任务树）'}`,
              ...(boundName !== '' && conn ? [`榫卯连接：${conn.ok ? `已连接（项目 ${conn.projectId} · 实例 ${conn.instanceId}）` : `未连接（${conn.error}）`}`] : []),
              '',
              rows.length ? rows.join('\n') : '（榫卯与注册表里都还没有项目）',
            ].join('\n')
          },
        }),
      ),
    'nexttodo-project: tool list',
  )

  ctx.effect(
    () =>
      ctx.tools.register(
        defineTool({
          name: 'nexttodo_project_select',
          description:
            '把当前会话绑定到一个项目（一会话一项目），并自动注册/连接榫卯——不用再让用户说「连接」。项目还不在榫卯里时会自动在榫卯创建。绑定后本会话的记忆库与任务树换成该项目的，其他会话不受影响。用户说「这个会话用 X 项目」「切到 X 项目」时用这个。',
          parameters: {
            project: { type: 'string', required: true, description: '项目名（榫卯项目或 JSONG 注册表项目名）、榫卯项目 id，或项目目录绝对路径' },
          },
          output: TEXT_OUTPUT,
          async execute(args, exec) {
            const key = String(args?.project ?? '').trim()
            if (key === '') throw new Error('请给出项目名或项目目录')
            const sessionId = sessionIdOfAgent(exec?.agent)
            if (sessionId === '') {
              throw new Error('拿不到当前会话 id（exec.agent 缺失），无法做会话级绑定；让用户在侧边栏「项目」面板的「会话绑定」区操作。')
            }
            const { target, conn } = await shared.bindSession(sessionId, key)
            const mem = await memoryInfo(cfg, target.name)
            const hubLine = conn.ok
              ? `榫卯：已自动连接（项目 ${conn.projectId} · 实例 ${conn.instanceId}）`
              : `榫卯：绑定成功但暂未连接（${conn.error}）；主机恢复后下一轮会自动重连`
            return `已绑定到本会话：${target.name}\n目录：${target.path || '（无本地目录）'}\n记忆库：${mem.dir}（${mem.index ? `${mem.entries} 条记忆` : '尚无索引'}）\n${hubLine}\n下一轮注入生效。`
          },
        }),
      ),
    'nexttodo-project: tool select',
  )

  ctx.effect(
    () =>
      ctx.tools.register(
        defineTool({
          name: 'nexttodo_project_create',
          description:
            '新建项目：直接在榫卯里建项目（POST /api/projects）；填了项目目录时同时建目录、记忆库并登记 JSONG 注册表。建完自动绑定当前会话并连接榫卯。用户说「新建项目 X，目录放 Y」时用这个。',
          parameters: {
            name: { type: 'string', required: true, description: '项目名（榫卯里同名项目已存在则复用）' },
            path: { type: 'string', description: '可选：项目目录绝对路径，填了会建目录与记忆库并登记 JSONG 注册表' },
            description: { type: 'string', description: '可选：项目描述' },
          },
          output: TEXT_OUTPUT,
          async execute(args, exec) {
            const sessionId = sessionIdOfAgent(exec?.agent)
            const created = await serialize(() => shared.createProject(args))
            const mem = await memoryInfo(cfg, created.name)
            const lines = [
              `${created.existedInHub ? '榫卯里已有同名项目，已复用并准备绑定' : '已在榫卯创建项目'}：${created.name}`,
              `榫卯项目 id：${created.hub.id}`,
              `目录：${created.path || '（无本地目录，仅榫卯项目）'}`,
              created.path ? `记忆库：${mem.dir}（${mem.index ? `${mem.entries} 条记忆` : '尚无索引'}）` : '',
            ].filter(Boolean)
            if (sessionId === '') {
              lines.push('未拿到当前会话 id，未做自动绑定；让用户在侧边栏「项目」面板绑定。')
              return lines.join('\n')
            }
            await shared.setBinding(sessionId, created.name)
            const conn = await shared.connectBound(sessionId, created.name, { name: created.name, path: created.path, hub: created.hub }, { force: true })
            lines.push(conn.ok ? `已绑定到本会话并自动连接榫卯（项目 ${conn.projectId} · 实例 ${conn.instanceId}）` : `已绑定到本会话，但榫卯连接失败：${conn.error}`)
            return lines.join('\n')
          },
        }),
      ),
    'nexttodo-project: tool create',
  )

  ctx.effect(
    () =>
      ctx.tools.register(
        defineTool({
          name: 'nexttodo_project_rename',
          description:
            '给项目改名（后续改名）：榫卯项目走 project.update 改名，同时把 JSONG 注册表、超长记忆目录与会话绑定一起改到新名；项目 id 与项目目录路径不变，已连接的会话无需重连。用户说「把 X 项目改名为 Y」时用这个。',
          parameters: {
            project: { type: 'string', required: true, description: '要改名的项目：当前项目名、榫卯项目 id 或项目目录' },
            name: { type: 'string', required: true, description: '新项目名（不能与现有项目重名）' },
          },
          output: TEXT_OUTPUT,
          async execute(args, _exec) {
            const r = await serialize(() => shared.renameProject({ key: args?.project, name: args?.name }))
            const mem = await memoryInfo(cfg, r.to)
            return [
              `已改名：${r.from} → ${r.to}`,
              `榫卯项目 id：${r.hubId ?? '（不在榫卯）'}${r.hubSynced ? '（榫卯名称已更新，连接保持）' : ''}`,
              `JSONG 注册表：${r.registry ? '已改名' : '无此项目条目'}；超长记忆目录：${r.memoryDir ? `已搬到 ${mem.dir}` : '无目录'}`,
              `会话绑定：${r.rebound} 个会话已从旧名改到新名（下一轮注入用新名）`,
            ].join('\n')
          },
        }),
      ),
    'nexttodo-project: tool rename',
  )
}

// ---------------------------------------------------------------- 插件入口

export async function apply(ctx, config) {
  const cfg = { ...DEFAULTS, ...(config ?? {}) }
  const defineTool = (await loadDefineTool()) ?? fallbackDefineTool
  const injected = new Map()
  const binds = createBindState(cfg)
  // 会话 → 榫卯连接结果（成功/失败都缓存，30 秒内同一项目不重复打主机；绑定/手动 connect 会强制刷新）
  const connCache = new Map()
  await binds.load()

  // 启动时把「会话绑定里还没进榫卯」的既有项目补建到榫卯；list / 工具最多每 30 秒再补一次。
  let boundSyncAt = Date.now()
  function syncBoundLazy(minGapMs) {
    if (minGapMs > 0 && Date.now() - boundSyncAt < minGapMs) return Promise.resolve(null)
    boundSyncAt = Date.now()
    return syncBoundProjects(cfg).catch(() => null)
  }
  void syncBoundLazy(0)

  /** 绑定（或重绑）一个会话到项目，并自动连接榫卯。会话绑定始终只保留一个项目名。 */
  async function bindSession(sessionId, key) {
    const target = await serialize(async () => {
      await binds.load()
      const reg = await readRegistry(pathsOf(cfg).registry)
      try {
        return await findTarget(cfg, reg, key)
      } catch {
        return null
      }
    })
    if (!target) {
      let names = []
      try {
        const reg = await readRegistry(pathsOf(cfg).registry)
        names = reg.projects.map((i) => i.name)
      } catch {
        names = []
      }
      try {
        names = [...(await hubProjects(cfg)).map((h) => h.name), ...names]
      } catch {
        // 榫卯离线时只报注册表里的项目
      }
      const uniq = [...new Set(names)].filter(Boolean)
      throw new Error(`没有匹配「${key}」的项目。现有项目：${uniq.join('、') || '（空）'}`)
    }
    await setBinding(sessionId, target.name)
    const conn = await connectBound(sessionId, target.name, target, { force: true })
    return { target, conn }
  }

  /** 写入会话绑定（一会话只留一个项目）并确保会话出现在活跃会话表里。 */
  async function setBinding(sessionId, projectName) {
    await serialize(async () => {
      await binds.load()
      await applyRenameJournal()
      binds.state.bindings.set(sessionId, projectName)
      const info = binds.state.sessions.get(sessionId)
      if (info) info.lastActive = Date.now()
      else binds.state.sessions.set(sessionId, { workspace: '', lastActive: Date.now(), title: '' })
      binds.state.dirty = true
      await binds.persist()
    })
  }

  /**
   * 确保会话已绑定项目的榫卯连接：项目不在榫卯就自动建，再注册实例并 connect + 心跳。
   * 永不抛错（返回 {ok, error}），调用方按 ok 决定注入文案 / 返回提示。
   */
  async function connectBound(sessionId, name, target, opts = {}) {
    const now = Date.now()
    const cached = connCache.get(sessionId)
    if (!opts.force && cached && cached.name === name && now - cached.at < CONN_TTL_MS) return cached
    let entry
    try {
      let t = target
      if (!t || !t.hub) {
        const reg = await readRegistry(pathsOf(cfg).registry)
        const found = await findTarget(cfg, reg, name)
        if (found) t = found
      }
      if (!t) throw new Error(`没有匹配「${name}」的项目`)
      const hubProject = t.hub ?? (await ensureHubProject(cfg, t.name, t.path ? `JSONG 项目目录：${t.path}` : '')).project
      const conn = await connectSession(cfg, sessionId, hubProject.id)
      entry = { name: t.name, ok: true, projectId: hubProject.id, instanceId: conn.instanceId, error: '', at: Date.now() }
    } catch (error) {
      entry = { name, ok: false, projectId: null, instanceId: null, error: error?.message ?? String(error), at: Date.now() }
    }
    connCache.set(sessionId, entry)
    if (connCache.size > 400) connCache.delete(connCache.keys().next().value)
    return entry
  }

  /** 新建项目：榫卯建项目（同名复用）；填了目录再建目录/记忆库并登记 JSONG 注册表。须在 serialize 内调用。 */
  async function createProject(input) {
    const name = String(input?.name ?? '').trim()
    const target = norm(input?.path ?? '')
    const description = String(input?.description ?? '').trim()
    if (name === '') throw new Error('请给出项目名')
    if (target !== '' && !path.isAbsolute(target)) throw new Error(`项目目录要用绝对路径：${target}`)
    const p = pathsOf(cfg)
    if (target !== '') {
      const reg = await readRegistry(p.registry)
      const sameName = reg.projects.find((item) => item.name === name)
      if (sameName && norm(sameName.path).toLowerCase() !== target.toLowerCase()) {
        throw new Error(`项目名「${name}」已被 ${norm(sameName.path)} 使用，换个名字`)
      }
    }
    const ensured = await ensureHubProject(cfg, name, description || (target ? `JSONG 项目目录：${target}` : ''), { allowDeleted: true })
    let memoryDir = ''
    if (target !== '') {
      await mkdir(target, { recursive: true })
      memoryDir = `${p.memory}/${name}`
      await mkdir(memoryDir, { recursive: true })
      const reg = await readRegistry(p.registry)
      const existing = reg.projects.find((item) => item.name === name)
      if (!existing) {
        reg.projects.push({ name, path: target, created_at: stamp(), last_opened: stamp() })
        await writeJson(p.registry, reg)
      } else if (norm(existing.path).toLowerCase() === target.toLowerCase()) {
        existing.last_opened = stamp()
        await writeJson(p.registry, reg)
      }
    }
    return { name, path: target, memoryDir, hub: { id: ensured.project.id, name: ensured.project.name }, existedInHub: !ensured.created }
  }

  /**
   * 回放改名台账（榫卯主机在项目改名时写的 `.jsongai/project-renames.json`），把仍绑在旧名上的会话改到新名。
   * 只处理上次游标之后的新条目（旧台账不重放，防旧名被新项目复用后误绑）；幂等，须在 serialize 内、binds.load() 之后调用。
   */
  async function applyRenameJournal() {
    const file = `${pathsOf(cfg).root}/.jsongai/project-renames.json`
    let doc
    try {
      doc = JSON.parse(await readFile(file, 'utf8'))
    } catch {
      return 0
    }
    const list = Array.isArray(doc?.renames) ? doc.renames : []
    if (list.length === 0) return 0
    const cursorFile = `${cfg.bindingsFile}.renames-applied`
    let lastAt = ''
    try {
      lastAt = (await readFile(cursorFile, 'utf8')).trim()
    } catch {
      lastAt = ''
    }
    let newest = lastAt
    let changed = 0
    for (const item of list) {
      const at = typeof item?.at === 'string' ? item.at : ''
      if (at !== '' && lastAt !== '' && at <= lastAt) continue
      if (at === '' && lastAt !== '') continue
      const from = typeof item?.from === 'string' ? item.from : ''
      const to = typeof item?.to === 'string' ? item.to : ''
      if (from !== '' && to !== '' && from !== to) {
        for (const [sid, name] of binds.state.bindings) {
          if (name === from) {
            binds.state.bindings.set(sid, to)
            connCache.delete(sid)
            injected.delete(sid)
            changed += 1
          }
        }
      }
      if (at > newest) newest = at
    }
    if (newest !== lastAt) {
      try {
        await mkdir(path.dirname(cursorFile), { recursive: true })
        await writeFile(cursorFile, newest, 'utf8')
      } catch {
        // 游标写不了下次最多重复套用同一批台账（幂等），不影响绑定
      }
    }
    if (changed > 0) {
      binds.state.dirty = true
      await binds.persist()
    }
    return changed
  }

  /**
   * 项目改名：榫卯项目走 project.update（主机联动注册表 / 超长记忆目录 / 改名台账），
   * JSONG 独有项目本地改；随后把会话绑定与连接/注入缓存切到新名。须在 serialize 内调用。
   */
  async function renameProject(input) {
    const key = String(input?.key ?? input?.from ?? '').trim()
    const to = validateProjectName(input?.name ?? input?.to)
    if (key === '') throw new Error('请给出要改名的项目')
    await binds.load()
    await applyRenameJournal()
    const p = pathsOf(cfg)
    const reg = await readRegistry(p.registry)
    const target = await findTarget(cfg, reg, key)
    if (!target) throw new Error(`没有匹配「${key}」的项目`)
    const from = target.name
    if (from === to) throw new Error('新旧项目名相同，没有改动')
    // 预检 JSONG 侧冲突：先拦下，避免榫卯已改名而本地注册表 / 记忆目录改不动。
    const lowered = to.toLowerCase()
    const clash = reg.projects.find((item) => item.name !== from && item.name.toLowerCase() === lowered)
    if (clash) throw new Error(`JSONG 注册表里已有同名项目「${clash.name}」，换个名字`)
    const oldDir = `${p.memory}/${from}`
    const newDir = `${p.memory}/${to}`
    const samePath = oldDir.toLowerCase() === newDir.toLowerCase()
    const hadDir = await pathExists(oldDir)
    if (hadDir && !samePath && (await pathExists(newDir))) {
      throw new Error(`超长记忆目录已存在同名项目：${newDir}，换个名字`)
    }
    const hadEntry = reg.projects.some((item) => item.name === from)
    let hubSynced = false
    if (target.hub) {
      const hubList = await hubProjects(cfg).catch(() => [])
      if (hubList.some((h) => h.id !== target.hub.id && String(h.name ?? '').toLowerCase() === lowered)) {
        throw new Error(`榫卯里已有同名项目「${to}」，换个名字`)
      }
      await hubCall(cfg, `/api/projects/${encodeURIComponent(target.hub.id)}/ops`, {
        method: 'POST',
        body: { ops: [{ op: 'project.update', name: to }] },
        timeoutMs: Math.max(cfg.hubTimeoutMs ?? 2500, 8000),
      })
      hubSynced = true
    }
    // 榫卯主机已联动时这里是空操作；JSONG 独有项目或旧主机时由插件补做注册表与记忆目录改名。
    await renameLocalStores(cfg, from, to)
    let rebound = 0
    for (const [sid, name] of binds.state.bindings) {
      if (name === from) {
        binds.state.bindings.set(sid, to)
        connCache.delete(sid)
        injected.delete(sid)
        rebound += 1
      }
    }
    if (rebound > 0) {
      binds.state.dirty = true
      await binds.persist()
    }
    return {
      from,
      to,
      hubId: target.hub?.id ?? null,
      hubSynced,
      registry: hadEntry,
      memoryDir: hadDir,
      rebound,
    }
  }

  /** 会话项目解析：只认本会话绑定，不回退全局。返回 {name, path, hubId, scope}；项目一时查不到也保留绑定名。 */
  async function resolveProject(sessionId) {
    if (!sessionId) return undefined
    const fresh = await binds.read()
    const boundName = fresh.bindings.get(sessionId)
    if (!boundName) return undefined
    const p = pathsOf(cfg)
    const reg = await readRegistry(p.registry).catch(() => ({ projects: [], current: {} }))
    const target = await findTarget(cfg, reg, boundName).catch(() => null)
    if (target) return { name: target.name, path: target.path, hubId: target.hub?.id ?? null, scope: 'session' }
    return { name: boundName, path: '', hubId: null, scope: 'session' }
  }

  registerTools(ctx, cfg, defineTool, binds, { connCache, bindSession, connectBound, createProject, setBinding, renameProject, applyRenameJournal, syncBound: syncBoundLazy })

  // 常用语料 chip 的宿主半边并到本插件挂载（与 jsong-project 时期相同，接口/存储不变），单独 try 不拖垮项目绑定。
  try {
    mountSnippets(ctx)
  } catch (error) {
    try {
      console.error('[nexttodo-project] snippets host mount failed:', error)
    } catch {
      /* ignore */
    }
  }

  // 常用语料 chip 的客户端发布：DSH 只给「Loader 条目」发布 dsh.client 声明的 bundle，这里运行时补一条（已有则跳过）。
  setTimeout(() => {
    const loader = ctx?.loader
    if (!loader || typeof loader.create !== 'function') return
    Promise.resolve()
      .then(async () => {
        let exists = false
        try {
          exists = Boolean(loader.resolve?.('jsong-snippets'))
        } catch {
          exists = false
        }
        if (exists) return 'entry already present'
        await loader.create({ id: 'jsong-snippets', name: '@local/dsh-jsong-snippets' })
        return 'entry created'
      })
      .then((note) => {
        appendFileSync(`${DSH_DIR}/jsong-snippets/entry-diag.txt`, `${new Date().toISOString()} ${note}\n`)
      })
      .catch(() => undefined)
  }, 50)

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
            // 先把主机改名台账回放到会话绑定，面板读到的就是新名；再把缺的会话绑定项目补建进榫卯。
            await serialize(async () => {
              await binds.load()
              await applyRenameJournal()
            }).catch(() => undefined)
            await syncBoundLazy(30_000)
            const fresh = await binds.read()
            const catalog = await buildCatalog(cfg)
            let instances = []
            if (catalog.hub.online) {
              try {
                instances = await hubInstances(cfg)
              } catch {
                instances = []
              }
            }
            const sessions = [...fresh.sessions.entries()]
              .sort((a, b) => (b[1].lastActive ?? 0) - (a[1].lastActive ?? 0))
              .slice(0, 20)
              .map(([id, info]) => {
                const bound = fresh.bindings.get(id) ?? null
                const boundProject = bound ? catalog.projects.find((p) => p.name === bound) : null
                const inst = instances.find((i) => i?.kind === (cfg.instanceKind || 'dsh') && i?.sessionRef === id) ?? null
                const connected = Boolean(inst && inst.projectId && boundProject && boundProject.hubId && inst.projectId === boundProject.hubId)
                return {
                  id,
                  ...info,
                  bound,
                  hub: inst ? { instanceId: inst.id, projectId: inst.projectId ?? null, status: inst.status ?? 'offline', connected } : null,
                }
              })
            sendJson(response, 200, {
              ok: true,
              aiId: cfg.aiId,
              accountRoot: pathsOf(cfg).root,
              registry: catalog.registry,
              memoryRoot: catalog.memoryRoot,
              hub: catalog.hub,
              projects: catalog.projects,
              sessions,
              bindings: Object.fromEntries(fresh.bindings),
              dirPickerKind: (() => {
                try {
                  const cap = ctx.directoryPicker?.capability?.()
                  return cap?.kind ?? 'none'
                } catch {
                  return 'none'
                }
              })(),
            })
          } catch (error) {
            sendJson(response, 500, { ok: false, error: error?.message ?? String(error) })
          }
        },
      }),
    'nexttodo-project: list route',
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
            if (action === 'pick-dir') {
              const cap = ctx.directoryPicker?.capability?.()
              if (!cap || typeof cap.pick !== 'function') {
                sendJson(response, 400, { ok: false, error: '当前 DSH 环境没有目录选择器服务' })
                return
              }
              try {
                const picked = await cap.pick(AbortSignal.timeout(300_000))
                sendJson(response, 200, { ok: true, result: { picked, kind: cap.kind ?? 'native' } })
              } catch (error) {
                sendJson(response, 400, { ok: false, error: error?.message ?? String(error) })
              }
              return
            }
            if (action === 'bind-session') {
              const sessionId = String(body?.session ?? '').trim()
              if (sessionId === '') throw new Error('缺少会话 id')
              const key = String(body?.key ?? '').trim()
              if (key === '') throw new Error('缺少项目')
              const { target, conn } = await bindSession(sessionId, key)
              sendJson(response, 200, {
                ok: true,
                result: {
                  bound: { session: sessionId, project: target.name },
                  hub: conn.ok ? { id: conn.projectId, name: target.name, instanceId: conn.instanceId, connected: true } : null,
                  hubError: conn.ok ? '' : conn.error,
                },
              })
              return
            }
            if (action === 'connect') {
              const sessionId = String(body?.session ?? '').trim()
              if (sessionId === '') throw new Error('缺少会话 id')
              const fresh = await binds.read()
              const boundName = fresh.bindings.get(sessionId)
              if (!boundName) throw new Error('本会话还没有绑定项目（一会话一项目：先用 chip/面板绑定）')
              const conn = await connectBound(sessionId, boundName, null, { force: true })
              if (!conn.ok) throw new Error(`连接榫卯失败：${conn.error}`)
              sendJson(response, 200, {
                ok: true,
                result: { session: sessionId, project: boundName, hub: { id: conn.projectId, name: boundName, instanceId: conn.instanceId, connected: true } },
              })
              return
            }
            if (action === 'create') {
              const created = await serialize(() => createProject(body))
              sendJson(response, 200, {
                ok: true,
                result: {
                  created: created.name,
                  path: created.path,
                  memoryDir: created.memoryDir,
                  hub: { id: created.hub.id, name: created.hub.name },
                  existedInHub: created.existedInHub,
                },
              })
              return
            }
            if (action === 'rename') {
              const renamed = await serialize(() => renameProject({ key: body?.key ?? body?.project ?? body?.from, name: body?.name ?? body?.to }))
              sendJson(response, 200, { ok: true, result: { renamed } })
              return
            }
            if (action === 'unbind-session') {
              let removed = null
              await serialize(async () => {
                await binds.load()
                removed = binds.state.bindings.get(String(body?.session ?? '').trim()) ?? null
                if (removed !== null) {
                  binds.state.bindings.delete(String(body.session).trim())
                  binds.state.deleted.add(String(body.session).trim())
                  binds.state.dirty = true
                  await binds.persist()
                }
              })
              const sid = String(body?.session ?? '').trim()
              connCache.delete(sid)
              let disconnected = false
              try {
                disconnected = await disconnectSession(cfg, sid)
              } catch {
                disconnected = false
              }
              sendJson(response, 200, { ok: true, result: { unbound: { session: sid, project: removed }, disconnected } })
              return
            }
            if (action === 'remove') {
              const result = await serialize(async () => {
                await binds.load()
                const p = pathsOf(cfg)
                const reg = await readRegistry(p.registry)
                const key = String(body?.key ?? '').trim()
                const index = reg.projects.findIndex((item) => item.name === key)
                if (index < 0) throw new Error(`JSONG 注册表里没有名为「${key}」的项目`)
                reg.projects.splice(index, 1)
                await writeJson(p.registry, reg)
                // 榫卯里仍有同名项目：绑定继续有效（项目以榫卯为主，只是不再走 JSONG 注册表的目录/记忆）。
                let hubHas = false
                let hubKnown = false
                try {
                  hubHas = (await hubProjects(cfg)).some((h) => h?.name === key)
                  hubKnown = true
                } catch {
                  hubKnown = false
                }
                let unbound = 0
                if (hubKnown && !hubHas) {
                  for (const [id, boundName] of binds.state.bindings) {
                    if (boundName === key) {
                      binds.state.bindings.delete(id)
                      binds.state.deleted.add(id)
                      unbound += 1
                    }
                  }
                  if (unbound > 0) {
                    binds.state.dirty = true
                    await binds.persist()
                  }
                }
                return { removed: key, hubHas, unbound }
              })
              sendJson(response, 200, { ok: true, result })
              return
            }
            throw new Error(`不认识的操作：${action || '(空)'}`)
          } catch (error) {
            sendJson(response, 400, { ok: false, error: error?.message ?? String(error) })
          }
        },
      }),
    'nexttodo-project: action route',
  )

  // 项目上下文注入：首轮或项目变化时给一次；绑定即自动连接榫卯（每轮按 30 秒节流续连/心跳）。
  if (cfg.injectContext) {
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
          if (!sessionId) return decision

          await serialize(async () => {
            await binds.load()
            await applyRenameJournal()
            const info = binds.state.sessions.get(sessionId)
            const now = Date.now()
            if (!info) binds.state.sessions.set(sessionId, { workspace: norm(header.cwd ?? ''), lastActive: now, title: titleFromDecision(decision) })
            else {
              if (now - (info.lastActive ?? 0) > 60_000) info.lastActive = now
              if (!info.title) {
                const t = titleFromDecision(decision)
                if (t !== '') info.title = t
              }
            }

            if (cfg.autoBindByCwd && !binds.state.bindings.get(sessionId)) {
              const reg = await readRegistry(pathsOf(cfg).registry).catch(() => ({ projects: [] }))
              const byDir = projectForCwd(reg, header.cwd)
              if (byDir) binds.state.bindings.set(sessionId, byDir.name)
            }

            // 首条消息前缀 @项目名 → 立即绑定（榫卯项目或 JSONG 注册表项目都认）
            if (!binds.state.bindings.get(sessionId)) {
              const firstUser = (Array.isArray(decision.messages) ? decision.messages : []).filter((m) => m?.source?.kind === 'user').at(-1)
              const head =
                String(
                  firstUser?.content
                    ?.filter?.((b) => b?.type === 'text')
                    .map((b) => b.text)
                    .join('\n') ?? '',
                )
                  .split('\n')
                  .find((l) => l.trim() !== '' && !l.trim().startsWith('【')) ?? ''
              const m = head.match(/^\s*[@＠]\s*(\S[^\s@【】]{0,79})/)
              if (m) {
                const reg = await readRegistry(pathsOf(cfg).registry).catch(() => ({ projects: [] }))
                const picked = await findTarget(cfg, reg, m[1]).catch(() => null)
                if (picked) binds.state.bindings.set(sessionId, picked.name)
              }
            }

            binds.state.dirty = true
            await binds.persist().catch(() => undefined)
          })

          const current = await resolveProject(sessionId)
          let conn = null
          if (current) {
            const cached = connCache.get(sessionId)
            if (cached && cached.name === current.name && Date.now() - cached.at < CONN_TTL_MS) conn = cached
            else conn = await connectBound(sessionId, current.name, current)
          }
          const key = current ? `${current.scope}:${current.name}` : 'none'
          const firstForProject = injected.get(sessionId) !== key
          const firstTurn = !injected.has(sessionId)
          const texts = []
          if (firstForProject) {
            injected.set(sessionId, key)
            if (injected.size > 200) injected.delete(injected.keys().next().value)
            texts.push(firstTurn ? projectMarker(cfg, current, conn) : await buildProjectSection(cfg, current, conn))
          }
          // 已绑定项目：首轮/换项目注入精简规范 + 体检；之后只在体检变化或稀疏提醒时注入，稳态 0 额外 token
          if (current) {
            const block = await buildCollabBlock(cfg, conn, firstForProject, sessionId, payload.turn)
            if (block) texts.push(block)
          }
          if (texts.length === 0) return decision

          return {
            ...decision,
            messages: [
              ...decision.messages,
              {
                id: `${sessionId}-${payload.turn}-nexttodo-project`,
                role: 'user',
                content: [{ type: 'text', text: texts.join('\n\n') }],
                source: SOURCE,
              },
            ],
          }
        } catch {
          return decision
        }
      },
      { prepend: true },
    )
  }
}

/** 会话的工作目录落在哪个已注册项目里（取最长匹配，避免把子项目绑到父项目）。 */
function projectForCwd(reg, cwd) {
  const here = norm(cwd).toLowerCase()
  if (here === '') return undefined
  let best
  let bestLen = -1
  for (const project of reg?.projects ?? []) {
    const dir = norm(project?.path).toLowerCase()
    if (dir === '') continue
    if (here !== dir && !here.startsWith(`${dir}/`)) continue
    if (dir.length > bestLen) {
      best = project
      bestLen = dir.length
    }
  }
  return best
}
