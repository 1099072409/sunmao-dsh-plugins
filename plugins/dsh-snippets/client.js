// 常用语料 · 面板半边（浏览器）
//
// composer 工具行左侧的「语料」chip（conversation.input.left 插槽，项目 chip 旁）：
//   - 点开弹层列出全部常用语料
//   - 点某条 → 文本插入输入框光标处（或追加到末尾），【不自动发送】
//   - 弹层内可新增 / 编辑 / 删除条目
// 宿主侧接口在 index.js，前缀 /plugin/jsong-snippets/api。
window.__ModuleLoader__.load({
  id: '@local/dsh-jsong-snippets',
  factory(require) {
    const React = require('react')
    const ReactDOM = (() => {
      try {
        return require('react-dom')
      } catch {
        return null
      }
    })()
    const h = React.createElement

    const API = '/plugin/jsong-snippets/api'

    const CSS = [
      '.jsChip{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border-radius:8px;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);',
      'color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;',
      'transition:color .12s,border-color .12s;white-space:nowrap;}',
      '.jsChip:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);}',
      '.jsChipDot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary);opacity:.85;flex:none;}',
      // ---- 弹层 ----
      '.jsPop{position:absolute;z-index:10000;width:340px;max-height:420px;display:flex;flex-direction:column;',
      'border-radius:12px;border:1px solid var(--dsw-alias-border-l1);',
      'background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 34px rgba(0,0,0,.32);overflow:hidden;}',
      '.jsPopHead{display:flex;align-items:center;gap:8px;padding:10px 12px 8px;border-bottom:1px solid var(--dsw-alias-border-l1);}',
      '.jsPopTitle{margin:0;font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.jsPopCount{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-secondary);}',
      '.jsList{list-style:none;margin:0;padding:6px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:4px;}',
      '.jsRow{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:9px;cursor:pointer;',
      'border:1px solid transparent;transition:background .12s,border-color .12s;}',
      '.jsRow:hover{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1);}',
      '.jsRowMain{flex:1;min-width:0;}',
      '.jsRowTitle{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary);',
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.jsRowPrev{margin-top:2px;font-size:11.5px;color:var(--dsw-alias-label-secondary);',
      'white-space:pre-wrap;word-break:break-all;display:-webkit-box;-webkit-line-clamp:2;',
      '-webkit-box-orient:vertical;overflow:hidden;}',
      '.jsRowBtn{flex:none;height:22px;padding:0 8px;border-radius:6px;font:inherit;font-size:11px;cursor:pointer;',
      'border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);}',
      '.jsRowBtn:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);}',
      '.jsRowBtn.is-danger:hover{color:var(--dsw-alias-state-error-primary);}',
      '.jsEmpty{margin:6px;padding:20px 14px;text-align:center;font-size:12px;border-radius:10px;',
      'border:1px dashed var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);}',
      // ---- 表单 ----
      '.jsForm{display:flex;flex-direction:column;gap:7px;padding:10px 12px;border-top:1px solid var(--dsw-alias-border-l1);}',
      '.jsInput{height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);',
      'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;outline:none;}',
      '.jsInput:focus{border-color:var(--dsw-alias-brand-primary);}',
      '.jsArea{min-height:70px;max-height:140px;padding:8px 10px;border-radius:8px;resize:vertical;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);',
      'color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:1.5;outline:none;}',
      '.jsArea:focus{border-color:var(--dsw-alias-brand-primary);}',
      '.jsFormBtns{display:flex;gap:8px;justify-content:flex-end;}',
      '.jsBtn{height:28px;padding:0 14px;border-radius:8px;font:inherit;font-size:12px;cursor:pointer;',
      'border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-primary);}',
      '.jsBtn.is-primary{background:var(--dsw-alias-brand-primary);border-color:transparent;color:#fff;font-weight:500;}',
      '.jsBtn:disabled{opacity:.45;cursor:default;}',
      '.jsErr{margin:0;font-size:11.5px;color:var(--dsw-alias-state-error-primary);}',
    ].join('')

    // ---------------------------------------------------------------- 插入输入框

    /** 找 composer 输入框：chip 附近的可见 textarea（找不到再试 contenteditable）。 */
    function findComposerInput(chipEl) {
      const candidates = [...document.querySelectorAll('textarea')].filter((t) => t.offsetParent !== null)
      if (candidates.length) {
        if (candidates.length === 1) return candidates[0]
        const rect = chipEl?.getBoundingClientRect()
        if (rect) {
          let best = null
          let bestDist = Infinity
          for (const t of candidates) {
            const r = t.getBoundingClientRect()
            // 输入框通常在工具行上方：取垂直距离最近的
            const dist = Math.abs(r.bottom - rect.top) + Math.abs(r.left - rect.left) * 0.01
            if (dist < bestDist) {
              bestDist = dist
              best = t
            }
          }
          if (best) return best
        }
        return candidates[candidates.length - 1]
      }
      // 回退：可见的 contenteditable（排除弹层内部）
      return (
        [...document.querySelectorAll('[contenteditable="true"]')].find(
          (el) => el.offsetParent !== null && !el.closest('.jsPop'),
        ) ?? null
      )
    }

    /**
     * 语料分段拆解：空行 = 新段落，单换行 = 段内软换行。
     * 为什么需要拆：DSH composer 是 Lexical（contenteditable）。它的 paste 处理走
     * `selection.insertText(整串)`，换行留在同一个文本节点里，在 HTML 里被折成空白，
     * 于是一条多段语料贴进去会变成一整行（2026-12-14 用户实测「分段没了」）。
     * 这里把语料拆成「文本 / 软换行 / 新段落」三种片段，逐个交给 execCommand，
     * 让 Lexical 自己生成 段落节点 与 换行节点。
     */
    function splitSegments(text) {
      const norm = String(text ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/^\n+|\n+$/g, '') // 首尾空行没有意义，留着会插入空段落
      const out = []
      norm.split(/\n{2,}/).forEach((para, pi) => {
        if (pi > 0) out.push({ kind: 'para' })
        para.split('\n').forEach((line, li) => {
          if (li > 0) out.push({ kind: 'break' })
          if (line) out.push({ kind: 'text', value: line })
        })
      })
      return out
    }

    // 宿主 conversation 服务（含 input hub → 各会话草稿 shell）。拿不到时退回 DOM 路径。
    let pluginCtx = null
    let conversationService = null

    /**
     * 算出「把语料拼进当前草稿」的结果。
     * 草稿里有引用 chip/引用块时无从换算光标，统一追加到末尾（换行分隔）。
     */
    function nextDraftWithSnippet(shell, text) {
      const cur = String(shell?.snapshot?.draft ?? '')
      const proj = shell?.projection ?? null
      const hasChips = (proj?.occurrences?.length ?? 0) + (proj?.quotes?.length ?? 0) > 0
      if (!cur) return text
      if (hasChips) return `${cur}\n${text}`
      const caret = proj?.caret
      if (typeof caret === 'number' && caret >= 0 && caret <= cur.length) {
        return cur.slice(0, caret) + text + cur.slice(caret)
      }
      return cur + text
    }

    function shellOf(conversation, sessionId) {
      try {
        const hub = conversation?.input
        if (!hub || !sessionId) return null
        try {
          if (typeof hub.shell === 'function') {
            const shell = hub.shell(sessionId)
            if (shell) return shell
          }
        } catch {
          /* 该会话 scope 尚未保留：试 scope face（与宿主/quote 插件同款降级） */
        }
        try {
          const sessions = pluginCtx?.get?.('sessions')
          if (typeof hub.for === 'function' && typeof sessions?.scope === 'function') {
            const scope = sessions.scope(sessionId)
            if (scope) return hub.for(scope) ?? null
          }
        } catch {
          /* 两条路都不通就当拿不到 */
        }
      } catch {
        /* ignore */
      }
      return null
    }

    /**
     * 走宿主原生写入草稿（保留分段）。
     * 为什么不用 execCommand：DSH composer 是 Lexical，只有宿主的 `setDraft` 会把每行拆成
     * 独立段落节点（$appendParagraphs）；逐条 execCommand 在 Lexical 批处理下断行会丢，
     * 点语料进去仍是一整段（2026-12-15 实测）。
     */
    function insertViaHost(conversation, sessionId, text) {
      try {
        const shell = shellOf(conversation, sessionId)
        if (!shell) return false
        const phase = shell.snapshot?.phase
        if (phase && phase !== 'plain' && phase !== 'claimed') return false
        const applyDraft =
          typeof shell.actions?.setDraft === 'function'
            ? (value) => shell.actions.setDraft(value)
            : typeof shell.setDraft === 'function'
              ? (value) => shell.setDraft(value)
              : null
        if (!applyDraft) return false
        applyDraft(nextDraftWithSnippet(shell, text))
        try {
          shell.focus?.()
        } catch {
          /* 聚焦失败不影响已写入的草稿 */
        }
        return true
      } catch {
        return false
      }
    }

    // 调试钩子：离线单测直接取这些规则；DevTools 里也能验分段是否正确
    if (typeof window !== 'undefined') {
      window.__jsongSnippetsDebug = { splitSegments, nextDraftWithSnippet, insertViaHost }
    }

    /**
     * 兜底：contenteditable（Lexical）里按段落插入；返回是否真的插进去了。
     * 仅当宿主 conversation 服务拿不到时才走这里。
     */
    function insertIntoEditable(el, text) {
      const doc = el.ownerDocument ?? document
      el.focus()
      const sel = doc.getSelection?.()
      if (sel && !(sel.anchorNode && el.contains(sel.anchorNode))) {
        // 光标不在编辑器里（例如刚点完 chip）：先放到末尾，否则 execCommand 无处落笔
        const range = doc.createRange()
        range.selectNodeContents(el)
        range.collapse(false)
        sel.removeAllRanges()
        sel.addRange(range)
      }
      const before = (el.innerText ?? '').length
      const exec = (cmd, val) => {
        try {
          return doc.execCommand(cmd, false, val)
        } catch {
          return false
        }
      }
      for (const seg of splitSegments(text)) {
        if (seg.kind === 'text') exec('insertText', seg.value)
        else if (seg.kind === 'break') exec('insertLineBreak')
        else exec('insertParagraph')
      }
      return (el.innerText ?? '').length > before
    }

    /**
     * 把文本插进输入框光标处（无选区则追加末尾），不触发送出。
     * React 受控组件必须走原型 native setter + input 事件，直接改 .value 会被 React 覆写回去。
     */
    function insertText(chipEl, text) {
      const input = findComposerInput(chipEl)
      if (!input) return false
      if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
        const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement
        const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set
        const current = input.value ?? ''
        const start = input.selectionStart ?? current.length
        const end = input.selectionEnd ?? start
        const next = current.slice(0, start) + text + current.slice(end)
        if (setter) setter.call(input, next)
        else input.value = next
        input.dispatchEvent(new Event('input', { bubbles: true }))
        const caret = start + text.length
        requestAnimationFrame(() => {
          try {
            input.focus()
            input.setSelectionRange(caret, caret)
          } catch {
            /* 部分实现不支持 setSelectionRange，忽略 */
          }
        })
        return true
      }
      // contenteditable（DSH composer 是 Lexical）：逐段插入，保住空行与换行
      try {
        if (insertIntoEditable(input, text)) return true
      } catch {
        /* 落到下面的一次性兜底 */
      }
      // 兜底：整串一次塞进编辑器（换行会丢，但至少内容不丢）
      try {
        input.focus()
        document.execCommand('insertText', false, text)
        return true
      } catch {
        return false
      }
    }

    // ---------------------------------------------------------------- 粘贴护栏

    // 引用/引用块在 DSH 剪贴板里用私用区字符占位（U+E100–E11D、U+FFFC），
    // 这类粘贴必须交给 DSH 自己还原成 chip，拦下来会把引用弄丢。
    const REF_PLACEHOLDER_RE = /[\uE100-\uE11D\uFFFC]/u

    // 最近一次渲染语料 chip 时的会话 id（手动粘贴时用它定位宿主草稿草稿 shell）
    let lastSessionId = null

    /**
     * 多行粘贴护栏：DSH 的 paste 把整串交给 `selection.insertText`，换行留在同一个
     * 文本节点里，HTML 里被折成空白 → 多段内容粘进聊天框会变成一整行。
     * 只拦「纯文本 + 含换行 + 无引用占位符 + 无文件」这一种，其余一律放行。
     * 优先走宿主 setDraft（和点语料同路，分段最稳）；拿不到服务才走 execCommand。
     */
    function installMultilinePasteGuard() {
      const onPaste = (event) => {
        if (event.defaultPrevented) return
        const dt = event.clipboardData
        if (!dt) return
        if (dt.files && dt.files.length) return
        let text = ''
        try {
          text = dt.getData('text/plain') ?? ''
        } catch {
          return
        }
        if (!text || !text.includes('\n') || REF_PLACEHOLDER_RE.test(text)) return
        const target = event.target?.closest?.('[contenteditable="true"]')
        if (!target) return
        event.preventDefault()
        event.stopPropagation()
        if (target.matches?.('[data-composer-input]') && insertViaHost(conversationService, lastSessionId, text)) return
        try {
          insertIntoEditable(target, text)
        } catch {
          /* 插不进去就让用户重试，不要在粘贴路径上抛错 */
        }
      }
      document.addEventListener('paste', onPaste, true)
      return () => document.removeEventListener('paste', onPaste, true)
    }

    // ---------------------------------------------------------------- 界面净化

    // 宿主每轮往会话里塞两类记账/提示词，模型要读，但用户不该看到：
    //   ① 助手回复末尾的内部记账：客【GOAL_STATUS】…【/GOAL_STATUS】、四行散文论证或论证表格、任务树标记；
    //   ② wb-workflow / scope-recall 的「上下文注入」行（项目锚点、超长记忆、回合合约…）。
    // 只隐藏 DOM，不改会话正文、不改注入——回合对账与记忆机制原样保留。
    const DISPLAY_HIDE_ATTR = 'data-jsong-clean-hide'
    const META_LABEL_RE = /^(论证依据|把握程度|负面影响|替代方案|论证项)\s*[：:]/
    const META_TABLE_RE = /论证项|论证依据[\s\S]*把握程度|把握程度[\s\S]*负面影响/
    const HIDE_SOURCE_RE = /wb-workflow|scope-recall|jsong-project/i

    // 任务树回合标记只认「整段是标记」的短行：格式可能被模型写歪成
    // 「任务树：M2.105 / M2.105.1 已完成（rev 287）。」「任务树：已更新 rev=7 —— …」「任务树：未更新 —— …」，
    // 所以只要冒号后带 已更新/未更新/未建立/rev 号/已完成 且整段 ≤160 字就认。
    function isMetaTreeText(text) {
      const t = String(text ?? '').trim()
      if (!t || t.length > 160 || !/^任务树\s*[：:]/.test(t)) return false
      return /(已更新|未更新|未建立|未开启)|rev\s*[=:：]?\s*\d+|已完成/.test(t.slice(3))
    }

    function isMetaParagraphText(text) {
      const t = String(text ?? '').trim()
      if (!t) return false
      return (
        t.includes('【GOAL_STATUS】') ||
        t.includes('【/GOAL_STATUS】') ||
        /^论证表格/.test(t) ||
        isMetaTreeText(t) ||
        META_LABEL_RE.test(t)
      )
    }

    function isMetaTableText(text) {
      return META_TABLE_RE.test(String(text ?? ''))
    }

    /**
     * 在一条助手消息的 DOM 里找要隐藏的记账块。
     * ① GOAL_STATUS 记账段：从带【GOAL_STATUS】开标记的块起，到【/GOAL_STATUS】闭标记块止；
     *   模型常把闭标记写丢（只写「【GOAL_STATUS】done」），此时从开标记块到消息末尾全算记账
     *   （2026-12-15 实测：页面/测试两条 bullet + 项/改法/证据表 + 任务树行全跟在后面露了出来）。
     * ② 其余：论证表、论证四行（≥2 行才算，避免把正文里偶然一句「负面影响：」当记账）、任务树标记。
     * 返回待隐藏的元素数组（文档序）。
     */
    function assistantMetaTargets(root) {
      if (!root || typeof root.querySelectorAll !== 'function') return []
      const blocks = [...root.querySelectorAll('p,li,table,pre,blockquote')]
      const hidden = new Set()
      const labels = []
      let strong = false

      let openIdx = -1
      for (let i = 0; i < blocks.length; i++) {
        // 只认「整个块以【GOAL_STATUS】开头」的记账段；正文里引用/提到这个词（如解释隐藏规则时写
        // 「从【GOAL_STATUS】起…」）不算，否则会把整条回复一路藏到末尾的闭标记（2026-12-15 19:07 实测整条被吞）。
        if (/^【GOAL_STATUS】/.test((blocks[i].textContent ?? '').trim())) { openIdx = i; break }
      }
      if (openIdx >= 0) {
        let endIdx = -1
        if ((blocks[openIdx].textContent ?? '').includes('【/GOAL_STATUS】')) endIdx = openIdx
        else {
          for (let j = openIdx + 1; j < blocks.length; j++) {
            if ((blocks[j].textContent ?? '').includes('【/GOAL_STATUS】')) { endIdx = j; break }
          }
        }
        if (endIdx < 0) endIdx = blocks.length - 1
        for (let i = openIdx; i <= endIdx; i++) hidden.add(blocks[i])
        strong = true
      }

      for (const el of blocks) {
        if (hidden.has(el)) continue
        const text = (el.textContent ?? '').trim()
        if (!text) continue
        if (el.tagName === 'TABLE') {
          if (isMetaTableText(text)) { hidden.add(el); strong = true }
          continue
        }
        if (/^论证表格/.test(text)) { hidden.add(el); strong = true; continue }
        if (isMetaTreeText(text)) { hidden.add(el); continue }
        if (META_LABEL_RE.test(text)) labels.push(el)
      }
      if (strong || labels.length >= 2) for (const el of labels) hidden.add(el)
      return blocks.filter((el) => hidden.has(el))
    }

    /** 注入行是否属于要隐藏的提示词（来源标签命中，或正文带 wb-workflow 的注入标记）。 */
    function shouldHideInjectionRow(sourceLabel, rowText) {
      return HIDE_SOURCE_RE.test(String(sourceLabel ?? '')) ||
        /【项目提示·每轮】|【超长记忆|【回合合约仍生效】|【汇报口径·三句人话】|## 踩坑常驻|【常驻规则｜/.test(String(rowText ?? ''))
    }

    function scanDisplayClean() {
      if (typeof document === 'undefined') return
      for (const el of document.querySelectorAll('[data-context-source]')) {
        const row = el.closest('[data-chat-flow-key]') || el.closest('[data-chat-node-key]')
        if (!row) continue
        if (shouldHideInjectionRow(el.textContent, row.textContent)) row.setAttribute(DISPLAY_HIDE_ATTR, '')
      }
      for (const node of document.querySelectorAll('[data-chat-flow-kind="assistant-step"]')) {
        const text = node.textContent ?? ''
        if (!/【GOAL_STATUS】|【\/GOAL_STATUS】|论证项|论证依据\s*[：:]|论证表格|任务树\s*[：:]/.test(text)) continue
        for (const el of assistantMetaTargets(node)) el.setAttribute(DISPLAY_HIDE_ATTR, '')
      }
    }

    function installDisplayCleaner() {
      if (typeof document === 'undefined' || !document.body) return () => {}
      if (document.querySelector('style[data-jsong-display-clean]')) return () => {}
      const style = document.createElement('style')
      style.setAttribute('data-jsong-display-clean', '')
      style.textContent = `[${DISPLAY_HIDE_ATTR}]{display:none!important}`
      document.head.appendChild(style)
      let timer = 0
      const schedule = () => {
        if (timer) return
        timer = setTimeout(() => {
          timer = 0
          try { scanDisplayClean() } catch { /* 净化失败不影响聊天 */ }
        }, 80)
      }
      const observer = new MutationObserver(schedule)
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      schedule()
      return () => {
        observer.disconnect()
        if (timer) clearTimeout(timer)
        style.remove()
      }
    }

    /**
     * 复制到剪贴板前剥掉同一类内部记账（显示层隐藏只管 DOM；宿主「复制」按钮读的是消息原文，
     * 2026-12-16 实测复制出来的文本仍带完整 GOAL_STATUS 段）。
     * 只剥整段/整表的记账，不改会话正文：GOAL_STATUS 段、论证表、四行论证、任务树标记行。
     */
    function stripMetaForClipboard(text) {
      let s = String(text ?? '')
      if (!s) return s
      // ① 成对的 GOAL_STATUS 段（不论是否独立成行/是否带闭标记）
      s = s.replace(/【GOAL_STATUS】[\s\S]*?【\/GOAL_STATUS】/g, '')
      const lines = s.split(/\r?\n/)
      const drop = new Array(lines.length).fill(false)
      const isTableRow = (l) => /^\s*\|.*\|\s*$/.test(l)
      const isLabelLine = (l) => /^(?:[-*+]\s+)?(?:\*\*)?(论证依据|把握程度|负面影响|替代方案|论证项)(?:\*\*)?\s*[：:]/.test(l.trim())
      // ② 论证表格（Markdown 表块，必须带论证列名，避免误伤正文数据表）
      for (let i = 0; i < lines.length; i++) {
        if (drop[i]) continue
        const t = lines[i].trim()
        if (t.startsWith('【/GOAL_STATUS】')) { drop[i] = true; continue }
        if (t.startsWith('【GOAL_STATUS】')) {
          // 开标记后没有闭标记：按合约记账在末尾，从这行剥到末尾
          for (let k = i; k < lines.length; k++) drop[k] = true
          break
        }
        if (isTableRow(lines[i])) {
          let j = i
          while (j < lines.length && isTableRow(lines[j])) j++
          const block = lines.slice(i, j).join('\n')
          if (/论证项/.test(block) || (/论证依据/.test(block) && /(把握程度|负面影响|替代方案)/.test(block))) {
            for (let k = i; k < j; k++) drop[k] = true
          }
          i = j - 1
        }
      }
      // ③ 四行散文论证（≥2 行标签才算）、论证表标题、任务树标记行
      const labelIdx = []
      for (let i = 0; i < lines.length; i++) {
        if (drop[i]) continue
        const t = lines[i].trim()
        if (!t) continue
        if (/^论证表格/.test(t)) { drop[i] = true; continue }
        if (t.length <= 160 && isMetaTreeText(t)) { drop[i] = true; continue }
        if (isLabelLine(lines[i])) labelIdx.push(i)
      }
      if (labelIdx.length >= 2) for (const i of labelIdx) drop[i] = true
      return lines.filter((_, i) => !drop[i]).join('\n').replace(/\n{3,}/g, '\n\n').trim()
    }

    const META_CLIP_HINT_RE = /【GOAL_STATUS】|【\/GOAL_STATUS】|论证表格|论证依据\s*[：:]|任务树\s*[：:]/

    /**
     * 复制口净化：
     *   - 宿主「复制」按钮走 navigator.clipboard.writeText（已核对 dsh-web-frontend 的 writeClipboard），
     *     在 Clipboard.prototype.writeText 外层包一层剥离；拿不到 clipboard（非安全上下文）时靠 copy 事件兜底。
     *   - 兜底 execCommand('copy') 走隐藏 textarea，也在 copy 事件里改写。
     */
    function installClipboardClean() {
      if (typeof navigator === 'undefined') return () => {}
      let restoreWrite = null
      try {
        const clip = navigator.clipboard
        if (clip && typeof clip.writeText === 'function') {
          const proto = Object.getPrototypeOf(clip)
          const target = proto && typeof proto.writeText === 'function' ? proto : clip
          const orig = target.writeText
          if (!orig || !orig.__jsongCleanWrapped) {
            const wrapped = function (text, ...rest) {
              return orig.call(this, stripMetaForClipboard(text), ...rest)
            }
            wrapped.__jsongCleanWrapped = true
            try {
              Object.defineProperty(target, 'writeText', { value: wrapped, configurable: true, writable: true })
              restoreWrite = () => {
                try { Object.defineProperty(target, 'writeText', { value: orig, configurable: true, writable: true }) } catch {}
              }
            } catch {
              try {
                clip.writeText = wrapped
                restoreWrite = () => { try { clip.writeText = orig } catch {} }
              } catch {}
            }
          }
        }
      } catch {
        /* 拿不到 clipboard 就只靠 copy 事件 */
      }
      const onCopy = (e) => {
        try {
          const t = e?.target
          if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') && typeof t.value === 'string') {
            const v = t.value
            if (META_CLIP_HINT_RE.test(v)) {
              const clean = stripMetaForClipboard(v)
              if (clean !== v) {
                if (e.clipboardData) { e.clipboardData.setData('text/plain', clean); e.preventDefault() }
              }
            }
            return
          }
          const active = typeof document !== 'undefined' ? document.activeElement : null
          if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return
          const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null
          const picked = sel ? String(sel) : ''
          if (picked && META_CLIP_HINT_RE.test(picked)) {
            const clean = stripMetaForClipboard(picked)
            if (clean !== picked && e.clipboardData) { e.clipboardData.setData('text/plain', clean); e.preventDefault() }
          }
        } catch {
          /* 复制口净化失败不拦用户复制 */
        }
      }
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('copy', onCopy, true)
      }
      return () => {
        if (restoreWrite) restoreWrite()
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('copy', onCopy, true)
        }
      }
    }

    if (typeof window !== 'undefined') {
      window.__jsongDisplayCleanDebug = {
        isMetaParagraphText,
        isMetaTableText,
        shouldHideInjectionRow,
        assistantMetaTargets,
        scanDisplayClean,
        stripMetaForClipboard,
        installClipboardClean,
        DISPLAY_HIDE_ATTR,
      }
    }

    // ---------------------------------------------------------------- chip 组件

    // 统一响应解析：非 2xx / 空响应体不再抛裸 JSON 异常，给人话提示
    async function readJson(res) {
      const raw = await res.text()
      if (raw) {
        try {
          return JSON.parse(raw)
        } catch {
          // fallthrough：响应体不是 JSON
        }
      }
      if (res.status === 404) {
        throw new Error('插件后端未就绪（路由不存在）——请重启 DSH 让宿主半边加载')
      }
      throw new Error(`服务异常 HTTP ${res.status}${raw ? `：${raw.slice(0, 120)}` : '（空响应）'}`)
    }

    function SnippetChip(props) {
      const sessionId = props?.sessionId
      if (sessionId) lastSessionId = sessionId
      const [open, setOpen] = React.useState(false)
      const [snippets, setSnippets] = React.useState(null)
      const [error, setError] = React.useState('')
      const [editing, setEditing] = React.useState(null) // null | {id?, title, text}
      const [saving, setSaving] = React.useState(false)
      const chipRef = React.useRef(null)
      const popRef = React.useRef(null)

      const refresh = React.useCallback(async () => {
        try {
          const res = await fetch(`${API}/list`, { cache: 'no-store' })
          const data = await readJson(res)
          if (data?.ok) {
            setSnippets(data.snippets ?? [])
            setError('')
          } else {
            setError(data?.error ?? '读取失败')
          }
        } catch (e) {
          setError(String(e?.message ?? e))
        }
      }, [])

      React.useEffect(() => {
        if (open) {
          refresh()
          setEditing(null)
        }
      }, [open, refresh])

      React.useEffect(() => {
        if (!open) return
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

      const placePop = () => {
        const rect = chipRef.current?.getBoundingClientRect()
        if (!rect) return { left: 12, bottom: 60 }
        const width = 340
        let left = rect.left
        if (left + width > window.innerWidth - 12) left = window.innerWidth - width - 12
        return { left: `${Math.max(8, left)}px`, bottom: `${window.innerHeight - rect.top + 6}px` }
      }

      const onInsert = (item) => {
        // 先走宿主原生 setDraft（唯一稳定保留分段的路）；拿不到服务再退回 DOM 插入
        const ok = insertViaHost(conversationService, sessionId, item.text) || insertText(chipRef.current, item.text)
        if (ok) setOpen(false)
        else setError('没找到输入框，请手动粘贴')
      }

      const onSave = async () => {
        if (!editing) return
        setSaving(true)
        setError('')
        try {
          const res = await fetch(`${API}/action`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'save', id: editing.id, title: editing.title, text: editing.text }),
          })
          const data = await readJson(res)
          if (data?.ok) {
            setEditing(null)
            refresh()
          } else {
            setError(data?.error ?? '保存失败')
          }
        } catch (e) {
          setError(String(e?.message ?? e))
        } finally {
          setSaving(false)
        }
      }

      const onDelete = async (item) => {
        try {
          const res = await fetch(`${API}/action`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'delete', id: item.id }),
          })
          const data = await readJson(res)
          if (data?.ok) refresh()
          else setError(data?.error ?? '删除失败')
        } catch (e) {
          setError(String(e?.message ?? e))
        }
      }

      const chip = h(
        'button',
        {
          ref: chipRef,
          className: 'jsChip',
          type: 'button',
          title: '常用语料：点选即填入输入框，不自动发送',
          onClick: () => setOpen((v) => !v),
        },
        h('span', { className: 'jsChipDot' }),
        '语料',
      )

      const rows = (snippets ?? []).map((item) =>
        h(
          'li',
          { className: 'jsRow', key: item.id, onClick: () => onInsert(item) },
          h(
            'div',
            { className: 'jsRowMain' },
            h('div', { className: 'jsRowTitle' }, item.title),
            h('div', { className: 'jsRowPrev' }, item.text.length > 120 ? `${item.text.slice(0, 120)}…` : item.text),
          ),
          h(
            'button',
            {
              className: 'jsRowBtn',
              type: 'button',
              title: '编辑',
              onClick: (e) => {
                e.stopPropagation()
                setEditing({ id: item.id, title: item.title, text: item.text })
              },
            },
            '改',
          ),
          h(
            'button',
            {
              className: 'jsRowBtn is-danger',
              type: 'button',
              title: '删除',
              onClick: (e) => {
                e.stopPropagation()
                onDelete(item)
              },
            },
            '删',
          ),
        ),
      )

      const form = editing
        ? h(
            'div',
            { className: 'jsForm', onClick: (e) => e.stopPropagation() },
            h('input', {
              className: 'jsInput',
              placeholder: '标题（显示在列表里）',
              value: editing.title,
              onChange: (e) => setEditing({ ...editing, title: e.target.value }),
            }),
            h('textarea', {
              className: 'jsArea',
              placeholder: '语料内容（选择后填进输入框）',
              value: editing.text,
              onChange: (e) => setEditing({ ...editing, text: e.target.value }),
            }),
            error ? h('p', { className: 'jsErr' }, error) : null,
            h(
              'div',
              { className: 'jsFormBtns' },
              h('button', { className: 'jsBtn', type: 'button', onClick: () => setEditing(null) }, '取消'),
              h(
                'button',
                {
                  className: 'jsBtn is-primary',
                  type: 'button',
                  disabled: saving || !editing.title.trim() || !editing.text.trim(),
                  onClick: onSave,
                },
                saving ? '保存中…' : '保存',
              ),
            ),
          )
        : h(
            'div',
            { className: 'jsForm' },
            error ? h('p', { className: 'jsErr' }, error) : null,
            h(
              'div',
              { className: 'jsFormBtns' },
              h(
                'button',
                { className: 'jsBtn', type: 'button', onClick: () => setEditing({ id: null, title: '', text: '' }) },
                '＋ 新增语料',
              ),
            ),
          )

      const pop = h(
        'div',
        { ref: popRef, className: 'jsPop', style: { ...placePop(), display: open ? 'flex' : 'none' } },
        h(
          'div',
          { className: 'jsPopHead' },
          h('p', { className: 'jsPopTitle' }, '常用语料'),
          h('span', { className: 'jsPopCount' }, snippets ? `${snippets.length} 条 · 点选填入不发送` : '加载中…'),
        ),
        snippets === null
          ? h('div', { className: 'jsEmpty' }, '加载中…')
          : snippets.length === 0
            ? h('div', { className: 'jsEmpty' }, '还没有语料，点下方「＋ 新增语料」加第一条')
            : h('ul', { className: 'jsList' }, rows),
        form,
      )

      const styleTag = h('style', null, CSS)

      // 弹层 portal 到 body（composer 容器裁剪溢出）；拿不到 react-dom 就退化为行内
      if (open && ReactDOM) {
        return h(React.Fragment, null, styleTag, chip, ReactDOM.createPortal(pop, document.body))
      }
      return h(React.Fragment, null, styleTag, chip)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 抓住宿主的 conversation 服务（多行语料只有它的 setDraft 能稳定保住分段）
        pluginCtx = ctx
        try {
          conversationService = ctx?.get?.('conversation') ?? null
        } catch {
          conversationService = null
        }
        try {
          ctx?.inject?.(['conversation'], (scope) => {
            conversationService = scope.get('conversation') ?? conversationService
            scope.effect?.(() => () => {
              conversationService = null
            })
          })
        } catch {
          /* 注入不上就继续用已有的 / DOM 兜底 */
        }
        // 多行粘贴保留分段（只拦纯文本多行、放行引用占位符与文件）
        try {
          const off = installMultilinePasteGuard()
          if (typeof ctx?.effect === 'function') ctx.effect(() => off, 'jsong-snippets: multiline paste guard')
        } catch {
          /* 护栏装不上不影响 chip 本身 */
        }
        // 界面净化：助手回复里的 GOAL_STATUS/论证表 + 提示词注入行只隐藏显示，不动会话数据
        try {
          const off = installDisplayCleaner()
          if (typeof ctx?.effect === 'function') ctx.effect(() => off, 'jsong-snippets: display cleaner')
        } catch {
          /* 净化装不上不影响聊天本身 */
        }
        // 复制到剪贴板时剥掉同一类记账（宿主复制按钮读的是原文，不走 DOM）
        try {
          const off = installClipboardClean()
          if (typeof ctx?.effect === 'function') ctx.effect(() => off, 'jsong-snippets: clipboard meta strip')
        } catch {
          /* 复制口净化装不上不影响聊天本身 */
        }
        // 与项目 chip 同款挂法：composer 工具行左侧
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'jsong-snippets',
              order: 31,
              inject: (sessionId) => ({ sessionId }),
            },
            SnippetChip,
          ),
        )
      },
    }
  },
})
