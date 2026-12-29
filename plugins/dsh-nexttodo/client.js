// 榫卯项目选择器 · 面板半边（浏览器）
//
// 两块 UI：
//   1. 侧边栏「项目」页签：项目卡片（榫卯项目 + JSONG 注册表项目）、会话绑定（下拉选择，显示榫卯连接状态）、新建（直接建在榫卯）。
//   2. composer 工具行左侧的项目 chip（conversation.input.left 插槽）：显示当前
//      会话绑定的项目，点开弹层即选即绑——绑定即自动连接榫卯，不用再提示「连接」。
// 每个会话必须显式绑定一个项目（没有全局默认，一会话一项目）——绑了才注入那个项目的记忆库
// 与任务树，未绑定的会话什么都不注入。宿主侧接口在 index.js，前缀 /plugin/nexttodo-project/api。
window.__ModuleLoader__.load({
  id: '@local/dsh-nexttodo',
  factory(require) {
    const React = require('react')
    // 弹层要 portal 到 body（composer 容器会裁剪溢出）；拿不到 react-dom 就退化为行内弹层
    const ReactDOM = (() => {
      try {
        return require('react-dom')
      } catch {
        return null
      }
    })()
    const h = React.createElement

    const PANEL_ID = 'nexttodo-project'
    const API = '/plugin/nexttodo-project/api'

    // 桌面外壳（Electron preload）直接暴露系统目录选择器：IPC dsh-desktop:directory-pick →
    // dialog.showOpenDialog，返回绝对路径或 null（取消）。浏览器开 Web GUI 时没有这个桥，
    // 那才回退到宿主 pick-dir 路由（需要 dsh-host-directory-picker 后端）。
    const desktopPicker = () => {
      const d = globalThis.__DSH_DIRECTORY_PICKER__
      return d && typeof d.pick === 'function' ? d : null
    }

    const CSS = [
      '.jpPage{box-sizing:border-box;display:flex;flex-direction:column;gap:14px;min-height:100%;height:100%;',
      'overflow-y:auto;padding:28px 36px 56px;color:var(--dsw-alias-label-primary);font-family:inherit;',
      'font-size:14px;line-height:1.55;}',
      '.jpHeader{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;}',
      '.jpTitle{margin:0;font-size:21px;line-height:1.3;font-weight:600;letter-spacing:.01em;}',
      '.jpSubtitle{margin:4px 0 0;font-size:12.5px;color:var(--dsw-alias-label-secondary);',
      'word-break:break-all;font-variant-numeric:tabular-nums;}',
      '.jpActions{display:flex;gap:8px;align-items:center;}',
      '.jpGhost{height:30px;padding:0 12px;border-radius:8px;font:inherit;font-size:12.5px;cursor:pointer;',
      'border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);',
      'transition:color .12s,border-color .12s;}',
      '.jpGhost:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);}',
      '.jpGhost:disabled{opacity:.45;cursor:default;}',
      '.jpNotice{margin:0;padding:10px 12px;border-radius:9px;font-size:12.5px;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);',
      'color:var(--dsw-alias-label-secondary);}',
      '.jpNotice.is-error{color:var(--dsw-alias-state-error-primary);}',
      '.jpCard{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-radius:12px;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);}',
      '.jpSectionHead{display:flex;align-items:center;gap:10px;}',
      '.jpSectionLabel{margin:0;font-size:12px;font-weight:600;letter-spacing:.05em;color:var(--dsw-alias-label-secondary);}',
      '.jpSectionRule{flex:1;height:1px;background:var(--dsw-alias-border-l1);}',
      '.jpEmpty{margin:4px 0 0;padding:18px 14px;text-align:center;font-size:12.5px;border-radius:10px;',
      'border:1px dashed var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);}',
      '.jpList{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;}',
      '.jpRow{display:flex;flex-direction:column;gap:0;border-radius:10px;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);',
      'transition:border-color .12s;}',
      '.jpRow:hover{border-color:var(--dsw-alias-border-l2);}',
      '.jpRowTop{display:flex;align-items:center;gap:10px;padding:11px 13px 8px;flex-wrap:wrap;}',
      '.jpDot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-brand-primary);opacity:.9;flex:none;}',
      '.jpRowName{font-size:14px;font-weight:600;min-width:0;word-break:break-all;}',
      '.jpBadges{display:flex;gap:6px;flex-wrap:wrap;margin-left:auto;align-items:center;}',
      '.jpBadge{padding:1px 9px;border-radius:999px;font-size:11.5px;line-height:1.7;',
      'border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);white-space:nowrap;}',
      '.jpBadge.is-mem{color:var(--dsw-alias-label-primary);}',
      '.jpBadge.is-tree{color:var(--dsw-alias-label-primary);}',
      '.jpBadge.is-hub{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);}',
      '.jpRowPath{padding:0 13px 9px;font-size:12px;color:var(--dsw-alias-label-secondary);word-break:break-all;}',
      '.jpRowFoot{display:flex;gap:8px;align-items:center;padding:0 13px 11px;}',
      '.jpMini{height:26px;padding:0 10px;border-radius:7px;font:inherit;font-size:12px;cursor:pointer;',
      'border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-primary);',
      'transition:border-color .12s;}',
      '.jpMini:hover{border-color:var(--dsw-alias-border-l2);}',
      '.jpMini.is-danger{color:var(--dsw-alias-state-error-primary);}',
      '.jpMini:disabled{opacity:.45;cursor:default;}',
      '.jpFormRow{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}',
      '.jpInput{flex:1 1 220px;min-width:0;height:36px;padding:0 12px;border-radius:9px;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);',
      'color:var(--dsw-alias-label-primary);font:inherit;outline:none;}',
      '.jpInput::placeholder{color:var(--dsw-alias-label-secondary);}',
      '.jpInput:focus{border-color:var(--dsw-alias-brand-primary);}',
      '.jpFolderBtn{flex:none;height:36px;padding:0 14px;border-radius:9px;font:inherit;font-size:13px;cursor:pointer;',
      'border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-primary);',
      'display:inline-flex;align-items:center;gap:6px;}',
      '.jpFolderBtn:hover{border-color:var(--dsw-alias-border-l2);}',
      '.jpFolderBtn:disabled{opacity:.45;cursor:default;}',
      '.jpPrimary{height:36px;padding:0 16px;border-radius:9px;border:1px solid transparent;',
      'background:var(--dsw-alias-brand-primary);color:#fff;font:inherit;font-weight:500;cursor:pointer;}',
      '.jpPrimary:disabled{opacity:.45;cursor:default;}',
      '.jpHint{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary);}',
      '.jpSessRow{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:10px;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);}',
      '.jpSessMain{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1;}',
      '.jpSessId{font-size:13px;font-weight:600;font-variant-numeric:tabular-nums;',
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.jpSessTime{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;}',
      '.jpSelect{flex:none;max-width:200px;height:30px;padding:0 26px 0 10px;border-radius:8px;',
      'border:1px solid var(--dsw-alias-border-l1);background-color:var(--dsw-alias-bg-layer-1);',
      'color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;appearance:none;outline:none;cursor:pointer;',
      'background-image:url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\' viewBox=\'0 0 10 6\'%3E%3Cpath d=\'M1 1l4 4 4-4\' fill=\'none\' stroke=\'%23888\' stroke-width=\'1.5\' stroke-linecap=\'round\'/%3E%3C/svg%3E");',
      'background-repeat:no-repeat;background-position:right 9px center;}',
      '.jpSelect:hover{border-color:var(--dsw-alias-border-l2);}',
      '.jpSelect:focus{border-color:var(--dsw-alias-brand-primary);}',
      '.jpSelect.is-bound{color:var(--dsw-alias-brand-primary);font-weight:600;}',
      // ---- composer chip ----
      '.jpChip{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 9px;border-radius:8px;',
      'border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);',
      'font:inherit;font-size:12px;cursor:pointer;max-width:190px;transition:color .12s,border-color .12s;}',
      '.jpChip:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);}',
      '.jpChip.is-bound{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);}',
      '.jpChip.is-bound .jpChipName{color:var(--dsw-alias-brand-primary);font-weight:600;}',
      '.jpChip svg{flex:none;}',
      '.jpChipName{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:120px;}',
      '.jpChipDot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-border-l2);}',
      '.jpChip.is-bound .jpChipDot{background:var(--dsw-alias-brand-primary);}',
      '.jpPop{position:fixed;z-index:99999;min-width:230px;max-width:300px;max-height:340px;overflow-y:auto;',
      'padding:6px;border-radius:11px;border:1px solid var(--dsw-alias-border-l2);',
      'background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 32px rgba(0,0,0,.28);',
      'display:flex;flex-direction:column;gap:2px;}',
      '.jpPopHead{padding:6px 10px 4px;font-size:11px;letter-spacing:.05em;color:var(--dsw-alias-label-secondary);}',
      '.jpPopItem{display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:7px;border:none;',
      'background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer;',
      'text-align:left;width:100%;transition:background .1s;}',
      '.jpPopItem:hover{background:var(--dsw-alias-bg-layer-2);}',
      '.jpPopItem.is-active{color:var(--dsw-alias-brand-primary);font-weight:600;}',
      '.jpPopCheck{flex:none;font-size:12px;}',
      '.jpPopName{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.jpPopPath{font-size:10.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:150px;}',
      '.jpPopEmpty{padding:10px;font-size:12.5px;color:var(--dsw-alias-label-secondary);}',
      '.jpPopSep{height:1px;background:var(--dsw-alias-border-l1);margin:4px 6px;}',
      '.jpPopItem.is-danger{color:var(--dsw-alias-state-error-primary);}',
      // ---- 弹层内新建项目迷你表单 ----
      '.jpPopForm{display:flex;flex-direction:column;gap:6px;padding:8px 10px 6px;}',
      '.jpPopInput{height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);',
      'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;',
      'outline:none;min-width:0;}',
      '.jpPopInput::placeholder{color:var(--dsw-alias-label-secondary);}',
      '.jpPopInput:focus{border-color:var(--dsw-alias-brand-primary);}',
      '.jpPopRow{display:flex;gap:6px;align-items:center;}',
      '.jpPopRow .jpPopInput{flex:1;}',
      '.jpPopBtn{flex:none;height:30px;padding:0 10px;border-radius:8px;font:inherit;font-size:12px;cursor:pointer;',
      'border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-primary);',
      'display:inline-flex;align-items:center;gap:5px;transition:border-color .12s;}',
      '.jpPopBtn:hover{border-color:var(--dsw-alias-border-l2);}',
      '.jpPopBtn.is-primary{background:var(--dsw-alias-brand-primary);color:#fff;border-color:transparent;font-weight:500;}',
      '.jpPopBtn:disabled{opacity:.45;cursor:default;}',
      '.jpPopAdd{margin:2px 6px;}',
      '.jpPopAdd .jpPopBtn{width:100%;justify-content:center;color:var(--dsw-alias-label-secondary);}',
      '.jpPopAdd .jpPopBtn:hover{color:var(--dsw-alias-label-primary);}',
      '.jpPopHint{padding:0 10px 6px;font-size:11px;color:var(--dsw-alias-label-secondary);}',
    ].join('')

    function ProjectIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 20
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('path', { key: 'folder', d: 'M3.6 7.4a2 2 0 012-2h3.1l1.8 2.1h5.9a2 2 0 012 2v7.1a2 2 0 01-2 2H5.6a2 2 0 01-2-2z' }),
        h('path', { key: 'mark', d: 'M8.9 13.5l1.9 1.9 3.9-4.1' }),
      )
    }

    function SmallFolderIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: 14,
          height: 14,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M3.6 7.4a2 2 0 012-2h3.1l1.8 2.1h5.9a2 2 0 012 2v7.1a2 2 0 01-2 2H5.6a2 2 0 01-2-2z' }),
      )
    }

    function badge(text, kind) {
      return h('span', { className: `jpBadge${kind ? ` is-${kind}` : ''}`, key: text }, text)
    }

    function describeMemory(memory) {
      if (!memory || !memory.index) return '无记忆库'
      const parts = [`${memory.entries} 条记忆`]
      if (memory.compaction > 0) parts.push(`${memory.compaction} 次压缩`)
      return parts.join(' · ')
    }

    function describeTree(tree) {
      if (!tree || !tree.exists) return '无任务树'
      const total = tree.doing + tree.done + tree.todo + tree.blocked + tree.dead
      return `任务树 ${tree.done}/${total}`
    }

    function describeHub(project) {
      if (!project || !project.inHub) return '未进榫卯（绑定时自动建）'
      return `榫卯 · 任务 ${project.taskCount ?? 0}`
    }

    function projectPathText(project) {
      if (project && project.path) return project.path
      if (project && project.inHub) return `榫卯项目 ${project.hubId || ''}`.trim()
      return '（无本地目录）'
    }

    function ago(ts) {
      if (!ts) return ''
      const diff = Date.now() - ts
      if (diff < 60_000) return '刚刚活跃'
      if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
      if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
      return `${Math.floor(diff / 86_400_000)} 天前`
    }

    /** POST /action 的薄封装：返回整个 body（含 result），错误抛给调用方。 */
    async function post(payload) {
      const res = await fetch(`${API}/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = await res.json()
      if (!body || !body.ok) throw new Error((body && body.error) || `操作失败（HTTP ${res.status}）`)
      return body.result ?? {}
    }

    async function fetchList() {
      const res = await fetch(`${API}/list`, { headers: { accept: 'application/json' } })
      const body = await res.json()
      if (!body || !body.ok) throw new Error((body && body.error) || `读取失败（HTTP ${res.status}）`)
      return body
    }

    // ---------------------------------------------------------------- composer chip

    function ChipIcon() {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: 13,
          height: 13,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { key: 'f', d: 'M3.6 7.4a2 2 0 012-2h3.1l1.8 2.1h5.9a2 2 0 012 2v7.1a2 2 0 01-2 2H5.6a2 2 0 01-2-2z' }),
        h('path', { key: 'm', d: 'M8.9 13.5l1.9 1.9 3.9-4.1' }),
      )
    }

    /** composer 工具行左侧的项目 chip：显示当前会话绑定，点开弹层即选即绑 + 新建项目。 */
    function ProjectChip(props) {
      const sessionId = props && props.sessionId
      const [data, setData] = React.useState(null)
      const [open, setOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [form, setForm] = React.useState({ name: '', path: '' })
      const [showCreate, setShowCreate] = React.useState(false)
      const [creating, setCreating] = React.useState(false)
      const [picking, setPicking] = React.useState(false)
      const chipRef = React.useRef(null)
      const popRef = React.useRef(null)
      const [popPos, setPopPos] = React.useState(null)

      const load = React.useCallback(() => {
        if (!sessionId) return
        fetchList()
          .then((body) => {
            setData(body)
            setError('')
          })
          .catch((error) => setError(error?.message ?? String(error)))
      }, [sessionId])

      React.useEffect(() => {
        load()
        const id = setInterval(load, 30_000)
        return () => clearInterval(id)
      }, [load])

      // 打开时定位弹层；点外面 / Esc 关闭
      React.useEffect(() => {
        if (!open) {
          setPopPos(null)
          return
        }
        const rect = chipRef.current?.getBoundingClientRect()
        if (rect) {
          const width = 260
          const estH = 380
          const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 12))
          // 聊天框通常在屏幕底部：下方放不下就往上弹
          let top = rect.bottom + 6
          if (top + estH > window.innerHeight - 8) top = Math.max(8, rect.top - estH - 6)
          setPopPos({ left, top })
        }
        const onDown = (event) => {
          if (chipRef.current?.contains(event.target) || popRef.current?.contains(event.target)) return
          setOpen(false)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('mousedown', onDown)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('mousedown', onDown)
          document.removeEventListener('keydown', onKey)
        }
      }, [open])

      if (!sessionId) return null

      const sessions = data && Array.isArray(data.sessions) ? data.sessions : []
      const projects = data && Array.isArray(data.projects) ? data.projects : []
      const mine = sessions.find((item) => item.id === sessionId)
      const bound = (mine && mine.bound) || (data && data.bindings && data.bindings[sessionId]) || null
      const dirPickerOk = data ? data.dirPickerKind === 'native' : false

      const switchTo = async (name) => {
        setBusy(true)
        try {
          const res = name === null ? await post({ action: 'unbind-session', session: sessionId }) : await post({ action: 'bind-session', session: sessionId, key: name })
          const hubErr = res && res.hubError ? res.hubError : ''
          setError(hubErr ? `已绑定，但榫卯未连接：${hubErr}` : '')
          await fetchList().then(setData).catch(() => undefined)
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      // 目录选择：优先桌面外壳系统对话框（__DSH_DIRECTORY_PICKER__）；不可用再走宿主路由
      const pickDir = async () => {
        const desktop = desktopPicker()
        if (!desktop && !dirPickerOk) {
          setError(`目录选择不可用（当前 ${data?.dirPickerKind ?? '未知'}）：桌面应用内应可直接弹出；若在浏览器中打开，请彻底退出 DSH 后重启使后端加载`)
          return
        }
        setPicking(true)
        try {
          let picked = null
          if (desktop) {
            picked = await desktop.pick()
            if (picked == null) return // 用户取消，不提示
          } else {
            const result = await post({ action: 'pick-dir' })
            picked = result && result.picked
          }
          if (picked) {
            const base = String(picked).replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
            setForm((prev) => ({ ...prev, path: picked, name: prev.name.trim() === '' ? base : prev.name }))
          }
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setPicking(false)
        }
      }

      // 弹层内新建项目：创建成功后自动把本会话绑上去
      const createInPop = async () => {
        const name = form.name.trim()
        const target = form.path.trim()
        if (name === '') return
        setCreating(true)
        try {
          await post({ action: 'create', name, path: target })
          const res = await post({ action: 'bind-session', session: sessionId, key: name })
          const hubErr = res && res.hubError ? res.hubError : ''
          setError(hubErr ? `已创建并绑定，但榫卯未连接：${hubErr}` : '')
          setForm({ name: '', path: '' })
          setShowCreate(false)
          await fetchList().then(setData).catch(() => undefined)
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setCreating(false)
        }
      }

      const label = bound || '项目'

      const chip = h(
        'button',
        {
          ref: chipRef,
          className: `jpChip${bound ? ' is-bound' : ''}`,
          title: bound ? `本会话绑定：${bound}（点击切换；绑定即自动连接榫卯）` : '本会话未绑定项目（点击选择，绑定即自动连接榫卯）',
          onClick: () => {
            console.debug('[jp-chip] chip 点击，sessionId=', sessionId, 'projects=', projects.length, 'bound=', bound)
            setOpen((prev) => !prev)
          },
        },
        h('span', { className: 'jpChipDot' }),
        h(ChipIcon, { key: 'icon' }),
        h('span', { className: 'jpChipName', key: 'name' }, label),
      )

      const createSection = [
        h('div', { className: 'jpPopSep', key: 'csep' }),
        h(
          'div',
          { className: 'jpPopAdd', key: 'cadd' },
          h(
            'button',
            {
              className: 'jpPopBtn',
              disabled: busy || creating,
              onClick: () => setShowCreate((prev) => !prev),
            },
            showCreate ? '收起新建' : '＋ 新建项目',
          ),
        ),
        showCreate
          ? h(
              'div',
              { className: 'jpPopForm', key: 'cform' },
              h('input', {
                className: 'jpPopInput',
                placeholder: '项目名（直接建在榫卯里）',
                value: form.name,
                onChange: (event) => setForm((prev) => ({ ...prev, name: event.target.value })),
              }),
              h(
                'div',
                { className: 'jpPopRow' },
                h('input', {
                  className: 'jpPopInput',
                  placeholder: dirPickerOk ? '项目目录（可选；选目录自动填）' : '项目目录绝对路径（可选）',
                  value: form.path,
                  onChange: (event) => setForm((prev) => ({ ...prev, path: event.target.value })),
                }),
                h(
                  'button',
                  {
                    className: 'jpPopBtn',
                    onClick: () => pickDir(),
                    title: '打开系统目录选择对话框',
                  },
                  h(SmallFolderIcon, { key: 'i' }),
                  picking ? '…' : '选目录',
                ),
              ),
              h(
                'button',
                {
                  className: 'jpPopBtn is-primary',
                  disabled: busy || creating || form.name.trim() === '',
                  onClick: createInPop,
                },
                creating ? '创建中…' : '创建到榫卯并绑定到本会话',
              ),
              dirPickerOk
                ? null
                : h(
                    'div',
                    { className: 'jpPopHint', key: 'chint' },
                    `目录选择后端：未加载（${data?.dirPickerKind ?? 'none'}）。彻底退出 DSH（托盘右键退出）再启动后可用；路径也可手动粘贴。`,
                  ),
            )
          : null,
      ]

      const pop = open
        ? h(
            'div',
            {
              ref: popRef,
              className: 'jpPop',
              style: popPos ? { left: popPos.left, top: popPos.top } : undefined,
              onClick: (event) => event.stopPropagation(),
            },
            h('div', { className: 'jpPopHead', key: 'head' }, '把本会话绑定到项目（一会话一项目 · 自动连接榫卯）'),
            projects.length === 0
              ? h('div', { className: 'jpPopEmpty', key: 'empty' }, '榫卯与注册表里还没有项目，在下面新建一个（直接建在榫卯）。')
              : projects.map((project) =>
                  h(
                    'button',
                    {
                      className: `jpPopItem${bound === project.name ? ' is-active' : ''}`,
                      key: project.name,
                      disabled: busy,
                      title: projectPathText(project),
                      onClick: () => {
                        setOpen(false)
                        if (bound !== project.name) switchTo(project.name)
                      },
                    },
                    h('span', { className: 'jpPopCheck', key: 'c' }, bound === project.name ? '✓' : ''),
                    h('span', { className: 'jpPopName', key: 'n' }, project.name),
                    h('span', { className: 'jpPopPath', key: 'p' }, project.inHub ? projectPathText(project) : '未进榫卯 · 绑定即自动建'),
                  ),
                ),
            createSection,
            bound
              ? [
                  h('div', { className: 'jpPopSep', key: 'sep' }),
                  h(
                    'button',
                    {
                      className: 'jpPopItem is-danger',
                      key: 'unbind',
                      disabled: busy,
                      onClick: () => {
                        setOpen(false)
                        switchTo(null)
                      },
                    },
                    '解除绑定（不再注入项目记忆，并断开榫卯连接）',
                  ),
                ]
              : null,
            error ? h('div', { className: 'jpPopEmpty', key: 'err', style: { color: 'var(--dsw-alias-state-error-primary)' } }, error) : null,
          )
        : null

      // chip 与弹层自带头部样式（面板未打开时 composer 里没有样式来源，弹层会变成裸元素）
      const styleTag = h('style', { key: 'jp-css' }, CSS)

      // portal 到 body（composer 容器裁剪溢出）；react-dom 不可用时退化为 chip 包一层相对定位容器
      if (pop && ReactDOM && typeof ReactDOM.createPortal === 'function') {
        return h(React.Fragment, null, styleTag, chip, ReactDOM.createPortal(pop, document.body))
      }
      if (pop) {
        return h('span', { style: { position: 'relative', display: 'inline-flex' } }, styleTag, chip, pop)
      }
      return h(React.Fragment, null, styleTag, chip)
    }

    // ---------------------------------------------------------------- 侧栏面板

    function ProjectPanel() {
      const [state, setState] = React.useState({ status: 'loading', data: null, error: '' })
      const [busy, setBusy] = React.useState('')
      const [form, setForm] = React.useState({ open: false, name: '', path: '' })
      const [confirm, setConfirm] = React.useState('')
      const [renaming, setRenaming] = React.useState('')
      const [renameDraft, setRenameDraft] = React.useState('')
      const [picking, setPicking] = React.useState(false)

      const load = React.useCallback(async () => {
        try {
          const body = await fetchList()
          setState({ status: 'ready', data: body, error: '' })
        } catch (error) {
          setState({ status: 'ready', data: null, error: error && error.message ? error.message : String(error) })
        }
      }, [])

      React.useEffect(() => {
        load()
      }, [load])

      // 30 秒对一次账：在 JSONG AI 那边切了项目，这边不用手动刷新也能看到。
      React.useEffect(() => {
        const id = setInterval(load, 30_000)
        return () => clearInterval(id)
      }, [load])

      const act = React.useCallback(
        async (payload) => {
          setBusy(`${payload.action}:${payload.key || payload.name || payload.session || ''}`)
          try {
            await post(payload)
            setState((prev) => ({ ...prev, error: '' }))
            await load()
            return true
          } catch (error) {
            setState((prev) => ({ ...prev, error: error && error.message ? error.message : String(error) }))
            return false
          } finally {
            setBusy('')
          }
        },
        [load],
      )

      const data = state.data
      const projects = data && Array.isArray(data.projects) ? data.projects : []
      const sessions = data && Array.isArray(data.sessions) ? data.sessions : []
      const dirPickerOk = data ? data.dirPickerKind === 'native' : true
      const isBusy = busy !== ''

      // 目录选择：优先桌面外壳系统对话框（__DSH_DIRECTORY_PICKER__）；不可用再走宿主路由
      const pickDir = React.useCallback(async () => {
        const desktop = desktopPicker()
        if (!desktop && !dirPickerOk) {
          setState((prev) => ({
            ...prev,
            error: `目录选择不可用（当前 ${data?.dirPickerKind ?? '未知'}）：桌面应用内应可直接弹出；若在浏览器中打开，请彻底退出 DSH 后重启使后端加载`,
          }))
          return
        }
        setPicking(true)
        try {
          let picked = null
          if (desktop) {
            picked = await desktop.pick()
            if (picked == null) return // 用户取消，不提示
          } else {
            const result = await post({ action: 'pick-dir' })
            picked = result && result.picked
          }
          if (picked) {
            const base = String(picked).replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
            setForm((prev) => ({ ...prev, path: picked, name: prev.name.trim() === '' ? base : prev.name }))
          }
        } catch (error) {
          setState((prev) => ({ ...prev, error: error && error.message ? error.message : String(error) }))
        } finally {
          setPicking(false)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- dirPickerOk/data 由渲染作用域闭包读取，选择时机在点击后，值已稳定
      }, [dirPickerOk, data])

      const header = h(
        'div',
        { className: 'jpHeader', key: 'header' },
        h(
          'div',
          null,
          h('h2', { className: 'jpTitle' }, '项目'),
          h(
            'p',
            { className: 'jpSubtitle' },
            data
              ? data.hub && data.hub.online
                ? `榫卯 ${data.hub.url} · ${projects.length} 个项目（会话绑定即自动连接）`
                : `榫卯主机离线（${data.hub && data.hub.url ? data.hub.url : ''}）· 暂列 JSONG 注册表 ${projects.length} 个项目`
              : '读取榫卯项目列表…',
          ),
        ),
        h(
          'div',
          { className: 'jpActions' },
          h('button', { className: 'jpGhost', onClick: load, disabled: isBusy }, '刷新'),
          h(
            'button',
            {
              className: 'jpGhost',
              onClick: () => setForm((prev) => ({ ...prev, open: !prev.open })),
              disabled: isBusy,
            },
            form.open ? '收起' : '新建项目',
          ),
        ),
      )

      async function create() {
        if (form.name.trim() === '') return
        const ok = await act({ action: 'create', name: form.name.trim(), path: form.path.trim() })
        if (ok) setForm({ open: false, name: '', path: '' })
      }

      // 项目改名：榫卯项目连同 JSONG 注册表 / 超长记忆目录 / 会话绑定一起改到新名（保留项目 id 与目录）。
      async function submitRename(from) {
        const to = renameDraft.trim()
        if (to === '' || to === from) return
        const ok = await act({ action: 'rename', key: from, name: to })
        if (ok) {
          setRenaming('')
          setRenameDraft('')
        }
      }

      const createForm = form.open
        ? h(
            'div',
            { className: 'jpCard', key: 'form' },
            h('div', { className: 'jpFormRow' },
              h('input', {
                className: 'jpInput',
                placeholder: '项目名（直接建在榫卯里）',
                value: form.name,
                onChange: (event) => setForm((prev) => ({ ...prev, name: event.target.value })),
              }),
            ),
            h('div', { className: 'jpFormRow' },
              h('input', {
                className: 'jpInput',
                placeholder: '项目目录绝对路径（可选；留空只建在榫卯）',
                value: form.path,
                onChange: (event) => setForm((prev) => ({ ...prev, path: event.target.value })),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') create()
                },
              }),
              h(
                'button',
                {
                  className: 'jpFolderBtn',
                  onClick: () => pickDir(),
                  title: '打开系统目录选择对话框',
                },
                h(SmallFolderIcon, { key: 'i' }),
                picking ? '选择中…' : '选择目录',
              ),
              h(
                'button',
                {
                  className: 'jpPrimary',
                  disabled: isBusy || form.name.trim() === '',
                  onClick: create,
                },
                '创建',
              ),
            ),
            h('p', { className: 'jpHint' }, '项目会直接建在榫卯里；填了目录时同时建目录、记忆库并登记 JSONG 注册表。创建后到下面「会话绑定」区把会话绑上去（绑定即自动连接榫卯），或点 composer 左侧的项目 chip 新建即自动绑定。'),
          )
        : null

      // 会话绑定区：下拉选择代替逐项目按钮（项目多了也放得下）
      const sessionSection = data
        ? h(
            'div',
            { className: 'jpCard', key: 'sessions' },
            h(
              'div',
              { className: 'jpSectionHead' },
              h('p', { className: 'jpSectionLabel' }, '会话绑定'),
              h('div', { className: 'jpSectionRule' }),
              h('span', { className: 'jpHint' }, '每会话独立项目'),
            ),
            sessions.length
              ? h(
                  'ul',
                  { className: 'jpList' },
                  sessions.map((sess) => {
                    const boundName = sess.bound || ''
                    const connText = boundName
                      ? sess.hub && sess.hub.connected
                        ? '已连接榫卯'
                        : data.hub && data.hub.online
                          ? '榫卯未连接'
                          : '榫卯主机离线'
                      : ''
                    return h(
                      'li',
                      { className: 'jpSessRow', key: sess.id },
                      h(
                        'div',
                        { className: 'jpSessMain' },
                        h(
                          'span',
                          { className: 'jpSessId', title: `会话 id：${String(sess.id || '')}` },
                          sess.title ? String(sess.title) : `会话 ${String(sess.id || '').slice(0, 8)}`,
                        ),
                        h('span', { className: 'jpSessTime' }, connText ? `${connText} · ${ago(sess.lastActive)}` : ago(sess.lastActive)),
                      ),
                      h(
                        'select',
                        {
                          className: `jpSelect${boundName ? ' is-bound' : ''}`,
                          value: boundName,
                          disabled: isBusy,
                          title: boundName ? `本会话绑定：${boundName}` : '未绑定（不注入任何项目记忆）',
                          onChange: (event) => {
                            const value = event.target.value
                            if (value === boundName) return
                            if (value === '') act({ action: 'unbind-session', session: sess.id })
                            else act({ action: 'bind-session', session: sess.id, key: value })
                          },
                        },
                        h('option', { value: '', key: '__none' }, '未绑定（不注入记忆）'),
                        projects.map((project) =>
                          h('option', { value: project.name, key: project.name }, project.name),
                        ),
                      ),
                    )
                  }),
                )
              : h('p', { className: 'jpEmpty' }, '还没有活跃会话。在任意会话里发一条消息后，这里就会列出它。'),
            h(
              'p',
              { className: 'jpHint' },
              '发起新会话时可在第一条消息开头写 @项目名（如 @单细胞全流程）直接绑定，第一轮注入即生效；会话中途可在 composer 左侧的项目 chip 里即选即换。绑定后自动注册 DSH 实例并连接榫卯，不用再提示「连接」。',
            ),
          )
        : null

      const list = projects.length
        ? h(
            'ul',
            { className: 'jpList' },
            projects.map((project) => {
              const removeKey = `remove:${project.name}`
              return h(
                'li',
                { className: 'jpRow', key: project.name },
                h(
                  'div',
                  { className: 'jpRowTop' },
                  h('span', { className: 'jpDot' }),
                  h('span', { className: 'jpRowName' }, project.name),
                  h(
                    'div',
                    { className: 'jpBadges' },
                    badge(describeHub(project), project.inHub ? 'hub' : ''),
                    badge(describeMemory(project.memory), project.memory && project.memory.index ? 'mem' : ''),
                    badge(describeTree(project.tree), project.tree && project.tree.exists ? 'tree' : ''),
                  ),
                ),
                h('div', { className: 'jpRowPath', title: projectPathText(project) }, projectPathText(project)),
                renaming === project.name
                  ? h(
                      'div',
                      { className: 'jpRowFoot', key: 'rename' },
                      h('input', {
                        className: 'jpInput',
                        style: { flex: 1, minWidth: 0 },
                        placeholder: '新项目名',
                        value: renameDraft,
                        onChange: (event) => setRenameDraft(event.target.value),
                        onKeyDown: (event) => {
                          if (event.key === 'Enter') submitRename(project.name)
                          if (event.key === 'Escape') setRenaming('')
                        },
                      }),
                      h(
                        'button',
                        {
                          className: 'jpMini',
                          disabled: isBusy || renameDraft.trim() === '' || renameDraft.trim() === project.name,
                          onClick: () => submitRename(project.name),
                        },
                        busy === `rename:${project.name}` ? '改名中…' : '确认改名',
                      ),
                      h(
                        'button',
                        { className: 'jpMini', disabled: isBusy, onClick: () => setRenaming('') },
                        '取消',
                      ),
                    )
                  : h(
                  'div',
                  { className: 'jpRowFoot' },
                  h(
                    'button',
                    {
                      className: 'jpMini',
                      disabled: isBusy,
                      onClick: () => {
                        setConfirm('')
                        setRenaming(project.name)
                        setRenameDraft(project.name)
                      },
                    },
                    '改名',
                  ),
                  !project.inHub
                    ? confirm === project.name
                      ? h(
                          'button',
                          {
                            className: 'jpMini is-danger',
                            disabled: isBusy,
                            onClick: async () => {
                              const ok = await act({ action: 'remove', key: project.name })
                              if (ok) setConfirm('')
                            },
                          },
                          busy === removeKey ? '移除中…' : '确认移出 JSONG 注册表',
                        )
                      : h(
                          'button',
                          {
                            className: 'jpMini',
                            disabled: isBusy,
                            onClick: () => setConfirm(project.name),
                          },
                          '移出注册表',
                        )
                    : null,
                  !project.inHub && confirm === project.name
                    ? h(
                        'button',
                        { className: 'jpMini', onClick: () => setConfirm('') },
                        '取消',
                      )
                    : null,
                  project.last_opened
                    ? h('span', { className: 'jpHint', style: { marginLeft: 'auto' } }, `上次 ${project.last_opened}`)
                    : null,
                ),
              )
            }),
          )
        : h('p', { className: 'jpEmpty' }, '榫卯与注册表里都还没有项目。用上面的「新建项目」直接建在榫卯，或在榫卯里建好后点刷新。')

      const body = []
      body.push(h('style', { key: 'css' }, CSS))
      body.push(header)
      if (state.status === 'loading') body.push(h('p', { className: 'jpNotice', key: 'loading' }, '读取中…'))
      if (state.error) body.push(h('p', { className: 'jpNotice is-error', key: 'error' }, state.error))
      if (data && data.hub && !data.hub.online)
        body.push(
          h(
            'p',
            { className: 'jpNotice', key: 'huboff' },
            `榫卯主机当前离线（${data.hub.url}${data.hub.error ? `：${data.hub.error}` : ''}）。仍可查看/绑定注册表里的项目；绑定与连接会在主机恢复后自动补上。`,
          ),
        )
      if (data)
        body.push(
          h(
            'p',
            { className: 'jpHint', key: 'scope' },
            '一会话一项目（没有全局项目）：会话必须显式绑定项目才注入该项目的记忆库与任务树；绑定即自动在榫卯注册 DSH 实例并连接对应项目，不用再提示「连接」。DSH 会话的工作目录不变，文件操作仍按会话 workspace 解析，跨项目读写请用绝对路径。',
          ),
        )
      body.push(createForm)
      if (data) body.push(sessionSection)
      if (data)
        body.push(
          h(
            'div',
            { className: 'jpSectionHead', key: 'label' },
            h('p', { className: 'jpSectionLabel' }, '全部项目'),
            h('div', { className: 'jpSectionRule' }),
            h('span', { className: 'jpHint' }, `${projects.length} 个`),
          ),
        )
      if (data) body.push(list)

      return h('div', { className: 'jpPage' }, body)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 22,
              label: () => '项目',
            },
            ProjectIcon,
          ),
        )

        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, ProjectPanel))

        // composer 工具行左侧的项目 chip（goal 控件同款挂法：inject 回调拿到 sessionId）
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: PANEL_ID,
              order: 30,
              inject: (sessionId) => ({ sessionId }),
            },
            ProjectChip,
          ),
        )
      },
    }
  },
})
