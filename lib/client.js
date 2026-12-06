window.__ModuleLoader__.load({ id: 'dsh-qiling', factory: (require) => {
  const module = { exports: {} }
  const exports = module.exports
  const React = require('react')
  const { useEffect, useRef, useState } = React
  const CONFIG_ENDPOINT = '/plugins/dsh-qiling/config'
  const EVENTS_ENDPOINT = '/plugins/dsh-qiling/events'
  const MANIFEST_ENDPOINT = '/plugins/dsh-qiling/manifest'
  const FRAME_ENDPOINT = '/plugins/dsh-qiling/frame'
  const BALANCE_ENDPOINT = '/plugins/dsh-qiling/balance'
  const DIAGNOSTICS_ENDPOINT = '/plugins/dsh-qiling/diagnostics'
  const USAGE_ENDPOINT = '/plugins/dsh-qiling/usage'
  const LEDGER_ENDPOINT = '/plugins/dsh-qiling/ledger'
  const INSTALL_ENDPOINT = '/plugins/dsh-qiling/install-plan'

  const cardStyle = {
    listStyle: 'none', border: '1px solid var(--border-color, #d8d8d8)', borderRadius: 12,
    padding: 16, background: 'var(--surface-color, transparent)', display: 'grid', gap: 14,
  }
  const rowStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 20 }
  const selectStyle = { minWidth: 120, padding: '6px 10px', borderRadius: 8 }
  const BUBBLE_STATE_OPTIONS = [
    ['IDLE', '空闲'],
    ['THINKING', '思考中'],
    ['WORKING', '工作中'],
    ['WAITING', '等待确认'],
    ['SUCCESS', '完成'],
    ['ERROR', '错误'],
  ]
  const SOUND_STATE_OPTIONS = [
    ['SUCCESS', '对话完成'],
    ['ERROR', '工具出错'],
    ['APPROVAL', '等待审批'],
  ]
  const bubbleGridStyle = {
    display: 'grid', gridTemplateColumns: 'repeat(3, auto)', gap: '6px 14px',
    padding: '10px 12px', border: '1px solid var(--border-color, #d8d8d8)', borderRadius: 8,
  }

  function Field({ label, hint, children }) {
    return React.createElement('label', { style: rowStyle },
      React.createElement('span', null,
        React.createElement('span', { style: { display: 'block', fontWeight: 600 } }, label),
        React.createElement('small', { style: { display: 'block', opacity: 0.65, marginTop: 3 } }, hint),
      ),
      children,
    )
  }

  function BubbleStatePicker({ value, disabled, onChange, options = BUBBLE_STATE_OPTIONS }) {
    const selected = Array.isArray(value) ? value : []
    const toggle = (state, checked) => {
      const next = new Set(selected)
      if (checked) next.add(state)
      else next.delete(state)
      onChange([...next])
    }
    return React.createElement('div', { style: bubbleGridStyle },
      ...options.map(([state, label]) =>
        React.createElement('label', { key: state, style: { display: 'flex', alignItems: 'center', gap: 4 } },
          React.createElement('input', {
            type: 'checkbox', checked: selected.includes(state), disabled,
            onChange: (event) => toggle(state, event.target.checked),
          }),
          label,
        ),
      ),
    )
  }

  function BalancePanel({ enabled, source }) {
    const [snapshot, setSnapshot] = useState(null)
    const [busy, setBusy] = useState(false)
    const sequence = useRef(0)
    const request = async (force = false) => {
      const current = ++sequence.current
      setBusy(true)
      try {
        const response = await fetch(BALANCE_ENDPOINT, { method: force ? 'POST' : 'GET', cache: 'no-store' })
        if (!response.ok) throw new Error('balance request failed')
        const next = await response.json()
        if (current === sequence.current) setSnapshot(next)
      } catch {
        if (current === sequence.current) setSnapshot((previous) => ({ ...previous, status: 'error', error: '余额查询暂时不可用，请稍后刷新。' }))
      } finally {
        if (current === sequence.current) setBusy(false)
      }
    }
    useEffect(() => {
      setSnapshot(null)
      if (!enabled) return
      void request()
      const timer = setInterval(() => void request(), 60000)
      let stream
      try {
        stream = new EventSource(EVENTS_ENDPOINT)
        stream.onmessage = (event) => {
          try {
            const next = JSON.parse(event.data)
            if (next.kind !== 'balance') return
            sequence.current += 1
            setSnapshot(next)
            setBusy(false)
          } catch {}
        }
      } catch {}
      return () => { clearInterval(timer); stream?.close(); sequence.current += 1 }
    }, [enabled, source])
    if (!enabled) return null
    const money = (row, field) => new Intl.NumberFormat('zh-CN', {
      style: 'currency', currency: row.currency, minimumFractionDigits: 2, maximumFractionDigits: 4,
    }).format(row[field])
    return React.createElement('section', { 'aria-label': 'DeepSeek 余额', 'data-testid': 'dsh-qiling-balance', style: { borderTop: '1px solid var(--border-color, #d8d8d8)', paddingTop: 14 } },
      React.createElement('div', { style: rowStyle },
        React.createElement('strong', null, 'DeepSeek 余额'),
        React.createElement('button', { type: 'button', disabled: busy, onClick: () => void request(true) }, busy ? '查询中…' : '刷新余额'),
      ),
      snapshot?.source ? React.createElement('small', null, snapshot.source === 'account' ? '已登录的 DeepSeek 账户' : 'DSH 模型设置中的 API Key') : null,
      snapshot?.balances?.length ? React.createElement('table', { style: { width: '100%', textAlign: 'left', marginTop: 10 } },
        React.createElement('thead', null, React.createElement('tr', null,
          ...['币种', '总余额', '赠送', '充值'].map((label) => React.createElement('th', { key: label, scope: 'col' }, label)),
        )),
        React.createElement('tbody', null, ...snapshot.balances.map((row) => React.createElement('tr', { key: row.currency },
          React.createElement('th', { scope: 'row' }, row.currency),
          ...['total', 'granted', 'toppedUp'].map((field) => React.createElement('td', { key: field }, money(row, field))),
        ))),
      ) : null,
      snapshot?.error ? React.createElement('p', { role: 'status' }, snapshot.error) : null,
      snapshot?.available === false ? React.createElement('p', { role: 'status' }, '账户当前没有可用余额。') : null,
      snapshot?.checkedAt ? React.createElement('small', null,
        `${snapshot.status === 'error' ? '上次成功查询' : '更新时间'}：${new Date(snapshot.checkedAt).toLocaleTimeString()} · 每分钟自动刷新`,
      ) : !snapshot?.error ? React.createElement('p', { role: 'status' }, '正在查询余额…') : null,
    )
  }

  function CopyOverridesField({ value, writable, write }) {
    const [draft, setDraft] = useState(value ?? '')
    useEffect(() => { setDraft(value ?? '') }, [value])
    return React.createElement(Field, {
      label: '自定义文案',
      hint: 'JSON：{"thinking":"正在思考","success":["搞定啦","完成咯"]}。可用组名：idle、preparing、thinking、searching、editing、testing、commanding、working、waiting、approval、success、error、stopped、limit、toolError、result。留空恢复默认。',
    },
    React.createElement('textarea', {
      rows: 4, value: draft, disabled: !writable,
      style: { width: '100%', fontFamily: 'monospace', fontSize: 12, padding: 8, borderRadius: 8 },
      onChange: (event) => setDraft(event.target.value),
      onBlur: () => { if (draft !== (value ?? '')) void write('copyOverrides', draft) },
    }))
  }

  function UsageHistoryPanel() {
    const [range, setRange] = useState('7d')
    const [data, setData] = useState(null)
    const [busy, setBusy] = useState(false)
    useEffect(() => {
      let alive = true
      setBusy(true)
      fetch(USAGE_ENDPOINT + '?range=' + encodeURIComponent(range), { cache: 'no-store' })
        .then((response) => response.ok ? response.json() : Promise.reject(new Error('usage request failed')))
        .then((next) => { if (alive) setData(next) })
        .catch(() => { if (alive) setData({ totals: { cost: 0, tokens: 0, turns: 0 }, models: [], days: [], recent: [] }) })
        .finally(() => { if (alive) setBusy(false) })
      return () => { alive = false }
    }, [range])
    const money = (value) => new Intl.NumberFormat('zh-CN', {
      style: 'currency', currency: 'CNY', minimumFractionDigits: 2, maximumFractionDigits: 4,
    }).format(Number(value) || 0)
    const tokens = (value) => {
      const count = Number(value) || 0
      if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`
      if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`
      return String(Math.round(count))
    }
    return React.createElement('section', { 'aria-label': '用量历史', style: { borderTop: '1px solid var(--border-color, #d8d8d8)', paddingTop: 14 } },
      React.createElement('div', { style: rowStyle },
        React.createElement('strong', null, '用量历史'),
        React.createElement('div', { style: { display: 'flex', gap: 6 } },
          ...[['today', '今日'], ['7d', '近 7 天'], ['all', '全部']].map(([key, label]) => React.createElement('button', {
            key, type: 'button', disabled: busy, onClick: () => setRange(key),
            style: key === range ? { fontWeight: 600 } : undefined,
          }, label))),
      ),
      data ? React.createElement('div', { style: { display: 'grid', gap: 8, marginTop: 8 } },
        React.createElement('small', null, `${money(data.totals?.cost)} · ${tokens(data.totals?.tokens)} tokens · ${data.totals?.turns ?? 0} 轮`),
        data.models?.length ? React.createElement('div', null,
          ...data.models.slice(0, 6).map((row) => React.createElement('div', { key: row.model, style: { marginBottom: 4 } },
            React.createElement('small', null, `${row.model} · ${money(row.cost)} · ${Math.round((row.share || 0) * 100)}%`),
            React.createElement('div', { style: { height: 4, background: 'var(--border-color, #ddd)', borderRadius: 2 } },
              React.createElement('div', { style: {
                width: `${Math.max(2, Math.round((row.share || 0) * 100))}%`, height: 4,
                background: 'var(--accent-color, #4b8bf5)', borderRadius: 2,
              } })),
          ))) : null,
        data.days?.length ? React.createElement('table', { style: { width: '100%', fontSize: 12 } },
          React.createElement('thead', null, React.createElement('tr', null,
            ...['日期', '费用', 'tokens', '轮次'].map((label) => React.createElement('th', { key: label, style: { textAlign: 'left' } }, label)))),
          React.createElement('tbody', null, ...data.days.slice(0, 14).map((row) => React.createElement('tr', { key: row.date },
            React.createElement('td', null, row.date),
            React.createElement('td', null, money(row.cost)),
            React.createElement('td', null, tokens(row.tokens)),
            React.createElement('td', null, String(row.turns))))),
        ) : null,
        data.recent?.length ? React.createElement('details', null,
          React.createElement('summary', null, `最近 ${data.recent.length} 轮`),
          React.createElement('div', { style: { maxHeight: 160, overflow: 'auto', fontSize: 12 } },
            ...data.recent.map((row, index) => React.createElement('div', { key: index, style: { display: 'flex', justifyContent: 'space-between', gap: 8 } },
              React.createElement('span', null, `${new Date(row.at).toLocaleTimeString()} · ${row.model ?? 'unknown'}${row.peak ? ' · 高峰' : ''}`),
              React.createElement('span', null, `${money(row.cost)} · ${tokens(row.tokens)}`))))) : null,
      ) : React.createElement('p', { role: 'status' }, busy ? '正在加载…' : '暂无用量记录，跑一轮对话后这里会出现统计。'),
    )
  }

  const LEDGER_LABELS = Object.freeze({ consume: '消费', recharge: '充值', adjust: '调整' })

  // Today's spend is derived from an explicit ledger, so the page can explain
  // where the number came from and let the user correct it. Every automatic
  // classification is visible here; nothing is hidden behind the total.
  function LedgerPanel() {
    const [data, setData] = useState(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [kind, setKind] = useState('consume')
    const [currency, setCurrency] = useState('CNY')
    const [amount, setAmount] = useState('')

    const refresh = async () => {
      setBusy(true)
      try {
        const response = await fetch(LEDGER_ENDPOINT, { cache: 'no-store' })
        if (!response.ok) throw new Error('ledger request failed')
        setData(await response.json())
        setError('')
      } catch {
        setError('账本暂时不可用，稍后再试。')
      } finally {
        setBusy(false)
      }
    }

    useEffect(() => { void refresh() }, [])

    const write = async (payload) => {
      setBusy(true)
      try {
        const response = await fetch(LEDGER_ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error || '账本写入失败')
        setData(body)
        setError('')
        return true
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : String(failure))
        return false
      } finally {
        setBusy(false)
      }
    }

    const submit = async () => {
      const value = Number(amount)
      if (!Number.isFinite(value) || value <= 0) {
        setError('请填写大于 0 的金额。')
        return
      }
      if (await write({ currency, kind, amount: value })) setAmount('')
    }

    const money = (value, code) => {
      try {
        return new Intl.NumberFormat('zh-CN', {
          style: 'currency', currency: code, minimumFractionDigits: 2, maximumFractionDigits: 4,
        }).format(Number(value) || 0)
      } catch {
        return `${code} ${(Number(value) || 0).toFixed(2)}`
      }
    }
    const small = { padding: '2px 4px', borderRadius: 6, fontSize: 12 }
    const spent = data?.spent ?? {}
    const spentText = Object.keys(spent).length > 0
      ? Object.entries(spent).map(([code, value]) => money(value, code)).join(' / ')
      : '尚未记录到用量'
    const entries = Array.isArray(data?.entries) ? data.entries.slice(0, 8) : []
    return React.createElement('section', { 'aria-label': '今日账本', 'data-testid': 'dsh-qiling-ledger', style: { borderTop: '1px solid var(--border-color, #d8d8d8)', paddingTop: 14 } },
      React.createElement('div', { style: rowStyle },
        React.createElement('strong', null, '今日账本'),
        React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          React.createElement('small', null, spentText),
          React.createElement('button', { type: 'button', disabled: busy, onClick: () => void refresh() }, '刷新'),
        ),
      ),
      React.createElement('small', { style: { display: 'block', marginTop: 4, opacity: 0.65 } },
        '按余额快照自动记账：正常下降记为消费，一次下降超过 20 先记为平台调整，上升记为充值。可以补记一笔，也可以把某条改判。'),
      error ? React.createElement('small', { role: 'alert', style: { display: 'block', marginTop: 6, color: '#c0392b' } }, error) : null,
      React.createElement('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 } },
        React.createElement('select', { value: kind, disabled: busy, style: small, onChange: (event) => setKind(event.target.value) },
          ...Object.entries(LEDGER_LABELS).map(([value, label]) => React.createElement('option', { key: value, value }, label))),
        React.createElement('select', { value: currency, disabled: busy, style: small, onChange: (event) => setCurrency(event.target.value) },
          ...['CNY', 'USD'].map((code) => React.createElement('option', { key: code, value: code }, code))),
        React.createElement('input', {
          type: 'number', min: 0, step: 0.01, value: amount, disabled: busy, placeholder: '金额',
          style: { ...small, width: 96, padding: '4px 6px' },
          onChange: (event) => setAmount(event.target.value),
        }),
        React.createElement('button', { type: 'button', disabled: busy, onClick: () => void submit() }, '记一笔'),
      ),
      entries.length ? React.createElement('table', { style: { width: '100%', fontSize: 12, marginTop: 10 } },
        React.createElement('thead', null, React.createElement('tr', null,
          ...['时间', '类型', '金额', '来源', '说明'].map((label) => React.createElement('th', { key: label, style: { textAlign: 'left' } }, label)))),
        React.createElement('tbody', null, ...entries.map((entry) => React.createElement('tr', { key: entry.id },
          React.createElement('td', null, new Date(entry.at).toLocaleTimeString()),
          React.createElement('td', null, React.createElement('select', {
            value: entry.kind, disabled: busy, style: small,
            onChange: (event) => {
              const next = event.target.value
              if (next !== entry.kind) void write({ id: entry.id, kind: next })
            },
          }, ...Object.entries(LEDGER_LABELS).map(([value, label]) => React.createElement('option', { key: value, value }, label)))),
          React.createElement('td', null, money(entry.amount, entry.currency)),
          React.createElement('td', null, entry.source === 'manual' ? '手动' : '自动'),
          React.createElement('td', { style: { opacity: 0.7 } }, entry.note ?? entry.label ?? ''),
        ))),
      ) : React.createElement('small', { style: { display: 'block', marginTop: 10, opacity: 0.65 } }, busy ? '正在加载…' : '今天还没有账目。'),
    )
  }

  const INSTALL_STATE = Object.freeze({
    ready: ['可以安装', '#1a7f37'],
    blocked: ['需先退出 DSH', '#c0392b'],
    'up-to-date': ['已是最新', '#1f6feb'],
  })

  // Upgrading this plugin replaces the directory it is currently running from, so
  // the page can only check and prepare: it reports what is blocking, and hands
  // over the exact command (or scripts/upgrade.ps1) that refuses to run while DSH
  // or the helper is alive.
  function InstallPanel() {
    const [plan, setPlan] = useState(null)
    const [busy, setBusy] = useState(false)
    const [copied, setCopied] = useState(false)

    const check = async () => {
      setBusy(true)
      try {
        const response = await fetch(INSTALL_ENDPOINT, { cache: 'no-store' })
        setPlan(response.ok ? await response.json() : { state: 'blocked', reasons: ['安装检查不可用（请确认插件版本）。'] })
      } catch {
        setPlan({ state: 'blocked', reasons: ['安装检查不可用（本地接口无响应）。'] })
      } finally {
        setBusy(false)
      }
    }

    useEffect(() => { void check() }, [])

    const copy = async () => {
      const text = plan?.command ?? ''
      if (!text) return
      try {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      } catch {
        window.prompt('复制升级命令', text)
      }
    }

    const [label, color] = INSTALL_STATE[plan?.state] ?? ['检查中…', '#6b7280']
    return React.createElement('section', { 'aria-label': '安装与升级', 'data-testid': 'dsh-qiling-install', style: { borderTop: '1px solid var(--border-color, #d8d8d8)', paddingTop: 14 } },
      React.createElement('div', { style: rowStyle },
        React.createElement('strong', null, '安装与升级'),
        React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          React.createElement('small', { style: { color, fontWeight: 600 } }, label),
          React.createElement('button', { type: 'button', disabled: busy, onClick: () => void check() }, busy ? '检查中…' : '重新检查'),
        ),
      ),
      React.createElement('small', { style: { display: 'block', marginTop: 4, opacity: 0.65 } },
        `当前加载 ${plan?.loadedVersion ?? '—'} · 已安装 ${plan?.installedVersion ?? '未安装'} · 目标 ${plan?.packageVersion ?? '—'}（profile ${plan?.profile ?? '—'}）`),
      plan?.restartPending
        ? React.createElement('small', { style: { display: 'block', marginTop: 6, color: '#1f6feb' } }, '磁盘上的版本比运行中的新：重启 DSH 即可生效，无需再次安装。')
        : null,
      plan?.reasons?.length
        ? React.createElement('ul', { style: { margin: '6px 0 0 18px', padding: 0, fontSize: 12, opacity: 0.8 } },
          ...plan.reasons.map((reason, index) => React.createElement('li', { key: index }, reason)))
        : null,
      plan?.steps?.length
        ? React.createElement('ol', { style: { margin: '4px 0 0 18px', padding: 0, fontSize: 12, opacity: 0.8 } },
          ...plan.steps.map((step, index) => React.createElement('li', { key: index }, step)))
        : null,
      React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' } },
        React.createElement('code', { style: {
          flex: 1, minWidth: 240, padding: '6px 8px', borderRadius: 8, fontSize: 11,
          background: 'rgba(0,0,0,0.06)', overflowX: 'auto', whiteSpace: 'nowrap',
        } }, plan?.command ?? '—'),
        React.createElement('button', { type: 'button', disabled: !plan?.command, onClick: () => void copy() }, copied ? '已复制' : '复制命令'),
      ),
      React.createElement('small', { style: { display: 'block', marginTop: 6, opacity: 0.65 } },
        `或在终端运行 ${plan?.scriptPath ?? plan?.script ?? 'scripts/upgrade.ps1'}：它会检测 DSH/Helper 是否仍在运行并拒绝安装。`),
      plan?.rollbackCommand
        ? React.createElement('small', { style: { display: 'block', marginTop: 2, opacity: 0.5, wordBreak: 'break-all' } }, '回滚：' + plan.rollbackCommand)
        : null,
    )
  }

  function DiagnosticsPanel() {
    const [report, setReport] = useState(null)
    const [busy, setBusy] = useState(false)
    const [copied, setCopied] = useState(false)
    const run = async () => {
      setBusy(true)
      try {
        const response = await fetch(DIAGNOSTICS_ENDPOINT, { cache: 'no-store' })
        if (!response.ok) throw new Error('diagnostics request failed')
        setReport(await response.json())
      } catch (error) {
        setReport({ hints: ['自检请求失败：' + String(error?.message ?? error)] })
      } finally {
        setBusy(false)
      }
    }
    const copy = async () => {
      const text = JSON.stringify(report, null, 2)
      try {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      } catch {
        window.prompt('复制诊断信息', text)
      }
    }
    return React.createElement('section', { 'aria-label': '插件自检', style: { borderTop: '1px solid var(--border-color, #d8d8d8)', paddingTop: 14 } },
      React.createElement('div', { style: rowStyle },
        React.createElement('strong', null, '插件自检'),
        React.createElement('button', { type: 'button', disabled: busy, onClick: () => void run() }, busy ? '检查中…' : '运行自检'),
      ),
      report ? React.createElement('div', { style: { display: 'grid', gap: 6, marginTop: 8 } },
        React.createElement('small', null, `版本 ${report.plugin?.version ?? '?'} · Helper ${report.helper?.exists ? '正常' : '缺失'} · 设置${report.settings?.writable ? '可写' : '只读'}`),
        report.helper?.logPath ? React.createElement('small', null, `日志：${report.helper.logPath}`) : null,
        Array.isArray(report.hints) && report.hints.length
          ? React.createElement('ul', { style: { margin: 0, paddingLeft: 18 } },
            ...report.hints.map((hint, index) => React.createElement('li', { key: index }, hint)))
          : null,
        React.createElement('details', null,
          React.createElement('summary', null, '查看诊断 JSON'),
          React.createElement('pre', { style: { maxHeight: 180, overflow: 'auto', fontSize: 11, whiteSpace: 'pre-wrap' } }, JSON.stringify(report, null, 2)),
        ),
        React.createElement('button', { type: 'button', onClick: () => void copy() }, copied ? '已复制' : '复制诊断信息'),
      ) : React.createElement('p', { role: 'status' }, '检查安装、Helper、日志和设置写入状态；升级前请先完全退出 DSH。'),
    )
  }

  function QilingCard({ view } = {}) {
    const [status, setStatus] = useState('loading')
    const [value, setValue] = useState({})
    const [busy, setBusy] = useState(false)
    const patchSeq = useRef(0)
    const sliderTimers = useRef(new Map())
    const writable = status === 'ready' && !busy
    useEffect(() => {
      let active = true
      fetch(CONFIG_ENDPOINT, { cache: 'no-store' })
        .then(async (response) => {
          if (!response.ok) throw new Error(`settings request failed: ${response.status}`)
          return response.json()
        })
        .then((next) => { if (active) { setValue(next); setStatus('ready') } })
        .catch(() => { if (active) setStatus('unavailable') })
      return () => {
        active = false
        for (const timer of sliderTimers.current.values()) clearTimeout(timer)
        sliderTimers.current.clear()
      }
    }, [])
    const write = async (field, next) => {
      const seq = ++patchSeq.current
      setBusy(true)
      try {
        const response = await fetch(CONFIG_ENDPOINT, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ [field]: next }),
        })
        if (!response.ok) throw new Error(`settings write failed: ${response.status}`)
        const updated = await response.json()
        if (seq === patchSeq.current) {
          setValue(updated)
          setStatus('ready')
        }
      } catch {
        if (seq === patchSeq.current) setStatus('unavailable')
      } finally {
        if (seq === patchSeq.current) setBusy(false)
      }
    }
    const writeSlider = (field, next) => {
      // Keep the slider responsive while dragging: update the local value
      // immediately and send a single debounced PATCH once the user pauses.
      setValue((prev) => ({ ...prev, [field]: next }))
      // Invalidate any in-flight write so a stale response cannot overwrite
      // the optimistic slider value while the user keeps dragging.
      patchSeq.current += 1
      const pending = sliderTimers.current.get(field)
      if (pending) clearTimeout(pending)
      const timer = setTimeout(() => {
        sliderTimers.current.delete(field)
        void write(field, next)
      }, 250)
      sliderTimers.current.set(field, timer)
    }
    return React.createElement(view === 'page' ? 'section' : 'li', { style: cardStyle, 'data-testid': 'dsh-qiling-settings' },
      React.createElement('div', null,
        React.createElement('strong', { style: { fontSize: 16 } }, '器灵桌面伴侣'),
        React.createElement('p', { style: { margin: '5px 0 0', opacity: 0.72 } }, '跟随 DSH WebUI 或桌面端启动，在桌面上显示任务状态和余额。'),
      ),
      status === 'unavailable'
        ? React.createElement('span', { role: 'status' }, '器灵设置尚未连接到 DSH Host。')
        : status === 'loading'
        ? React.createElement('span', null, '正在读取设置…')
        : React.createElement(React.Fragment, null,
          React.createElement(Field, { label: '启用器灵', hint: '关闭后立即退出；重新开启无需单独启动程序。' },
            React.createElement('input', {
              type: 'checkbox', checked: value.enabled !== false, disabled: !writable,
              onChange: (event) => void write('enabled', event.target.checked),
            }),
          ),
          React.createElement(Field, { label: '角色大小', hint: `${Math.round((value.scale ?? 1) * 100)}%` },
            React.createElement('input', {
              type: 'range', min: 0.55, max: 1.4, step: 0.05, value: value.scale ?? 1,
              disabled: status !== 'ready',
              onChange: (event) => void writeSlider('scale', Number(event.target.value)),
            }),
          ),
          React.createElement(Field, { label: '活跃程度', hint: '待机动作结束后休息：安静 45～90 秒、标准 25～45 秒、活泼 12～22 秒。' },
            React.createElement('select', {
              value: value.activityLevel ?? 'normal', disabled: !writable, style: selectStyle,
              onChange: (event) => void write('activityLevel', event.target.value),
            },
            React.createElement('option', { value: 'quiet' }, '安静'),
            React.createElement('option', { value: 'normal' }, '标准'),
            React.createElement('option', { value: 'lively' }, '活泼')),
          ),
          React.createElement(Field, { label: '减少动态效果', hint: '减少走动、循环帧和程序化晃动。' },
            React.createElement('input', {
              type: 'checkbox', checked: value.reducedMotion === true, disabled: !writable,
              onChange: (event) => void write('reducedMotion', event.target.checked),
            }),
          ),
          React.createElement(Field, { label: '空闲走动', hint: '待机一段时间后随机走 60～120 px，碰到屏幕边缘停下；关掉就只做原地动作。' },
            React.createElement('input', {
              type: 'checkbox', checked: value.wander !== false, disabled: !writable,
              onChange: (event) => void write('wander', event.target.checked),
            }),
          ),
          React.createElement(Field, { label: '性能模式', hint: '标准 24fps；省电 12fps 隔帧播放（动作时长不变，单核占用约减半）；静态只保留当前帧。' },
            React.createElement('select', {
              value: value.performanceMode ?? 'normal', disabled: !writable, style: selectStyle,
              onChange: (event) => void write('performanceMode', event.target.value),
            },
            React.createElement('option', { value: 'normal' }, '标准 24fps'),
            React.createElement('option', { value: 'half' }, '省电 12fps'),
            React.createElement('option', { value: 'static' }, '静态'),
            ),
          ),
          React.createElement(Field, { label: '提示音', hint: '所有提示的总开关（只影响声音）。' },
            React.createElement('input', {
              type: 'checkbox', checked: value.soundEnabled !== false, disabled: !writable,
              onChange: (event) => void write('soundEnabled', event.target.checked),
            }),
          ),
          value.soundEnabled !== false
            ? React.createElement(Field, { label: '提示音与通知场景', hint: '分别选择对话结束、工具出错和等待审批时是否提示。取消勾选后该场景不再播放提示音；macOS 也不再弹出系统通知横幅。Windows / Linux 只播放声音。' },
                React.createElement(BubbleStatePicker, {
                  value: value.soundStates ?? ['SUCCESS', 'ERROR'],
                  options: SOUND_STATE_OPTIONS,
                  disabled: !writable,
                  onChange: (next) => void write('soundStates', next),
                }),
              )
            : null,
          React.createElement(CopyOverridesField, { value: value.copyOverrides ?? '', writable, write }),
          React.createElement(Field, { label: '气泡显示', hint: '常驻显示、完全隐藏，或自定义哪些状态显示气泡。' },
            React.createElement('select', {
              value: value.bubbleMode ?? 'always', disabled: !writable, style: selectStyle,
              onChange: (event) => void write('bubbleMode', event.target.value),
            },
            React.createElement('option', { value: 'always' }, '常驻显示'),
            React.createElement('option', { value: 'hidden' }, '完全隐藏'),
            React.createElement('option', { value: 'custom' }, '自定义显示状态')),
          ),
          (value.bubbleMode ?? 'always') !== 'hidden'
            ? React.createElement(Field, { label: '气泡大小', hint: `${Math.round((value.bubbleScale ?? 1) * 100)}%` },
                React.createElement('input', {
                  type: 'range', min: 0.8, max: 1.2, step: 0.05, value: value.bubbleScale ?? 1,
                  disabled: status !== 'ready',
                  onChange: (event) => void writeSlider('bubbleScale', Number(event.target.value)),
                }),
              )
            : null,
          (value.bubbleMode ?? 'always') === 'custom'
            ? React.createElement(Field, { label: '自定义显示状态', hint: '勾选后，只有这些状态出现时才会显示气泡。' },
                React.createElement(BubbleStatePicker, {
                  value: value.bubbleStates ?? ['SUCCESS', 'ERROR', 'WAITING'],
                  disabled: !writable,
                  onChange: (next) => void write('bubbleStates', next),
                }),
              )
            : null,
          React.createElement(Field, { label: '响应子 Agent', hint: '默认只跟随顶层任务，避免状态过度跳动。' },
            React.createElement('input', {
              type: 'checkbox', checked: value.includeSubagents === true, disabled: !writable,
              onChange: (event) => void write('includeSubagents', event.target.checked),
            }),
          ),
          React.createElement(Field, { label: '页面内桌宠', hint: '在 DSH 页面右下角显示一只跟随状态的小桌宠（纯装饰）；开关后刷新页面生效。' },
            React.createElement('input', {
              type: 'checkbox', checked: value.webOverlay === true, disabled: !writable,
              onChange: (event) => void write('webOverlay', event.target.checked),
            }),
          ),
          React.createElement(Field, { label: '打开 DSH', hint: '自动识别当前客户端；识别不准时可手动选择。' },
            React.createElement('select', { value: value.clientTarget ?? 'auto', disabled: !writable, style: selectStyle,
              onChange: (event) => void write('clientTarget', event.target.value) },
              React.createElement('option', { value: 'auto' }, '自动识别'),
              React.createElement('option', { value: 'web' }, 'WebUI'),
              React.createElement('option', { value: 'desktop' }, '桌面端'),
            ),
          ),
          React.createElement(Field, { label: '显示余额', hint: '气泡显示总余额，下方可查看赠送／充值明细。' },
            React.createElement('input', { type: 'checkbox', checked: value.balanceEnabled !== false, disabled: !writable,
              onChange: (event) => void write('balanceEnabled', event.target.checked) }),
          ),
          React.createElement(Field, { label: '余额来源', hint: '自动模式优先使用 API Key；账户余额和 API Key 余额可能不同。' },
            React.createElement('select', { value: value.balanceSource ?? 'auto', disabled: !writable, style: selectStyle,
              onChange: (event) => void write('balanceSource', event.target.value) },
              React.createElement('option', { value: 'auto' }, '自动'),
              React.createElement('option', { value: 'api-key' }, 'API Key'),
              React.createElement('option', { value: 'account' }, '已登录账户'),
            ),
          ),
          React.createElement(Field, { label: '显示本轮消耗', hint: '每轮完成后在气泡显示本轮 token 与估算费用；费用按 DeepSeek 峰谷价估算，仅供参考。' },
            React.createElement('input', { type: 'checkbox', checked: value.showTurnCost !== false, disabled: !writable,
              onChange: (event) => void write('showTurnCost', event.target.checked) }),
          ),
          React.createElement(Field, { label: '余额预警', hint: '余额低于阈值时弹提醒；回到阈值以上后重新布防。' },
            React.createElement('input', { type: 'checkbox', checked: value.balanceAlertEnabled !== false, disabled: !writable,
              onChange: (event) => void write('balanceAlertEnabled', event.target.checked) }),
          ),
          React.createElement(Field, { label: '预警阈值', hint: '低于该金额时提醒（按币种原值比较）。' },
            React.createElement('input', { type: 'number', min: 0, step: 0.5, value: value.balanceAlertThreshold ?? 2, disabled: !writable, style: selectStyle,
              onChange: (event) => void write('balanceAlertThreshold', Number(event.target.value)) }),
          ),
          React.createElement(Field, { label: '今日预算提醒', hint: '今日已用超过预算时弹提醒；依赖「今日已用」记账。' },
            React.createElement('input', { type: 'checkbox', checked: value.budgetAlertEnabled === true, disabled: !writable,
              onChange: (event) => void write('budgetAlertEnabled', event.target.checked) }),
          ),
          React.createElement(Field, { label: '每日预算', hint: '单位与余额币种一致（默认元）。' },
            React.createElement('input', { type: 'number', min: 0, step: 1, value: value.dailyBudget ?? 20, disabled: !writable, style: selectStyle,
              onChange: (event) => void write('dailyBudget', Number(event.target.value)) }),
          ),
          React.createElement(BalancePanel, { enabled: value.balanceEnabled !== false && value.enabled !== false, source: value.balanceSource ?? 'auto' }),
          React.createElement(LedgerPanel),
          React.createElement(InstallPanel),
          React.createElement(UsageHistoryPanel),
          React.createElement(DiagnosticsPanel),
          busy ? React.createElement('small', { role: 'status' }, '正在保存…') : null,
        ),
    )
  }

  // In-page companion (opt-in via the webOverlay setting). It mirrors the same
  // companion protocol the desktop helper consumes, so the page corner shows
  // the same status text, turn cost and balance without a second source of
  // truth. The core below is DOM-free and unit-tested; the component only
  // mirrors the snapshot it publishes. Every failure path still ends in "no
  // pet", never in an exception reaching the WebUI.
  const OVERLAY_INTERACTION_COOLDOWN_MS = 1200
  const OVERLAY_BUBBLE_MS = 1800
  const OVERLAY_IDLE_LINGER_MS = 3200
  const OVERLAY_DOUBLE_CLICK_MS = 320
  const OVERLAY_TEXT_LIMIT = 120
  const OVERLAY_COPY = Object.freeze({
    head_pat: '摸摸也不能让我少干活哦~',
    tail: '尾巴不是进度条啦！',
    poke: '戳我干嘛，任务还在跑呢',
    double: '好啦好啦，知道你喜欢我~',
  })

  // The balance snapshot already carries a localized one-line summary
  // ("API 余额 ¥12.34 · 今日已用 ¥1.20"). Only fall back to the structured rows
  // when a host sends balances without that summary.
  function formatBalanceChip(snapshot) {
    const summary = typeof snapshot?.summary === 'string' ? snapshot.summary.trim() : ''
    if (summary) return summary
    const rows = Array.isArray(snapshot?.balances) ? snapshot.balances : []
    const parts = rows.map((row) => {
      try {
        return new Intl.NumberFormat('zh-CN', {
          style: 'currency', currency: row.currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
        }).format(row.total)
      } catch {
        return ''
      }
    })
    return parts.filter(Boolean).join(' · ')
  }

  function createOverlayRuntime(manifest, options = {}) {
    const clips = manifest?.clips ?? {}
    const stateMap = manifest?.stateMap ?? {}
    const workingMap = manifest?.workingActivityMap ?? {}
    const nowOf = typeof options.now === 'function' ? options.now : Date.now
    const listeners = new Set()
    let reducedMotion = options.reducedMotion === true
    let published = null
    let running = false
    let handle = 0

    const runtime = {
      clip: '', frames: [], frameMs: 42, loop: true, index: 0, spent: 0, lastTick: -1,
      base: 'idle', pulseClip: '', pulseUntil: 0, overlayClip: '',
      lastInteractionAt: null, bubble: null, balance: '',
    }

    const clipFor = (state, activity) =>
      (state === 'WORKING' && workingMap[activity]) || stateMap[state] || 'idle'

    const clipDuration = (name) => {
      const clip = clips[name]
      if (!clip || !Array.isArray(clip.frames)) return 0
      return clip.frames.length * (clip.frameMs || 42)
    }

    const applyClip = (name) => {
      if (runtime.clip === name) return false
      const clip = clips[name] || clips.idle
      if (!clip || !Array.isArray(clip.frames) || clip.frames.length === 0) return false
      runtime.clip = name
      runtime.frames = clip.frames
      runtime.frameMs = clip.frameMs || 42
      runtime.loop = clip.loop !== false
      runtime.index = 0
      runtime.spent = 0
      return true
    }

    const showBubble = (text, detail, until) => {
      const trimmed = typeof text === 'string' ? text.trim() : ''
      if (!trimmed) {
        runtime.bubble = null
        return
      }
      runtime.bubble = {
        text: trimmed.slice(0, OVERLAY_TEXT_LIMIT),
        detail: typeof detail === 'string' ? detail.trim().slice(0, OVERLAY_TEXT_LIMIT) : '',
        until: Number.isFinite(until) && until > 0 ? until : 0,
      }
    }

    const snapshot = () => ({
      clip: runtime.clip,
      frame: runtime.frames.length > 0 ? runtime.frames[runtime.index] : null,
      bubble: runtime.bubble ? { text: runtime.bubble.text, detail: runtime.bubble.detail } : null,
      balance: runtime.balance,
    })

    const publish = (force = false) => {
      const next = snapshot()
      if (!force && published
        && published.frame === next.frame
        && published.clip === next.clip
        && published.balance === next.balance
        && (published.bubble === null ? next.bubble === null
          : next.bubble !== null
            && published.bubble.text === next.bubble.text
            && published.bubble.detail === next.bubble.detail)) return
      published = next
      for (const listener of listeners) {
        try {
          listener(next)
        } catch {}
      }
    }

    const handleMessage = (message) => {
      if (!message || typeof message !== 'object') return false
      const at = nowOf()
      let changed = false
      if (message.kind === 'config') {
        const next = message.reducedMotion === true
        if (next !== reducedMotion) {
          reducedMotion = next
          changed = true
          // Reduced motion freezes frame advancement, so an interaction clip
          // would never reach its final frame and would pin the pet there.
          if (reducedMotion && runtime.overlayClip) {
            runtime.overlayClip = ''
            changed = applyClip(runtime.pulseClip || runtime.base) || changed
          }
        }
      } else if (message.kind === 'balance') {
        const next = formatBalanceChip(message)
        if (next && next !== runtime.balance) {
          runtime.balance = next
          changed = true
        }
      } else if (message.kind === 'state') {
        if (stateMap[message.state]) {
          runtime.base = clipFor(message.state, message.activity)
          if (message.state === 'IDLE') {
            // Idle itself never opens a bubble; it only lets the last one linger
            // briefly, so a finished task stays readable without a permanent card.
            if (runtime.bubble && runtime.bubble.until === 0) {
              runtime.bubble.until = at + OVERLAY_IDLE_LINGER_MS
              changed = true
            }
            if (runtime.pulseUntil === 0 && !runtime.overlayClip) changed = applyClip(runtime.base) || changed
          } else {
            runtime.pulseUntil = 0
            runtime.pulseClip = ''
            showBubble(message.message, message.detail, 0)
            changed = true
            if (!runtime.overlayClip) changed = applyClip(runtime.base) || changed
          }
        }
      } else if (message.kind === 'task') {
        if (message.state === 'WORKING' && message.activity && workingMap[message.activity]) {
          runtime.base = clipFor('WORKING', message.activity)
          if (runtime.pulseUntil === 0 && !runtime.overlayClip) changed = applyClip(runtime.base) || changed
        }
      } else if (message.kind === 'pulse') {
        const name = clipFor(message.state)
        if (clips[name]) {
          const ttl = Number(message.ttlMs) > 0 ? Number(message.ttlMs) : 0
          const floor = reducedMotion ? 0 : clipDuration(name)
          // A longer running pulse of the same clip is never cut short.
          runtime.pulseUntil = Math.max(at + ttl, at + floor, runtime.pulseUntil)
          runtime.pulseClip = name
          runtime.base = clipFor(message.resumeState, message.resumeActivity)
          // One-shot attention outranks a click animation, like the native helper.
          runtime.overlayClip = ''
          showBubble(message.message, message.detail, runtime.pulseUntil)
          applyClip(name)
          changed = true
        }
      }
      if (changed) publish()
      return changed
    }

    const advance = (timestamp) => {
      const at = nowOf()
      let changed = false
      // A clip switch resets the frame clock: the old elapsed time belongs to the
      // previous clip and would otherwise fast-forward the new one.
      let resync = false
      if (runtime.pulseUntil > 0 && at >= runtime.pulseUntil) {
        runtime.pulseUntil = 0
        runtime.pulseClip = ''
        if (!runtime.overlayClip) changed = applyClip(runtime.base) || changed
        changed = true
        resync = true
      }
      if (runtime.overlayClip && runtime.frames.length > 0 && !runtime.loop
        && runtime.index >= runtime.frames.length - 1) {
        runtime.overlayClip = ''
        changed = applyClip(runtime.pulseClip || runtime.base) || changed
        resync = true
      }
      if (runtime.bubble && runtime.bubble.until > 0 && at >= runtime.bubble.until) {
        runtime.bubble = null
        changed = true
      }
      if (runtime.frames.length > 0 && typeof timestamp === 'number') {
        if (!resync && runtime.lastTick >= 0 && !reducedMotion) {
          runtime.spent += timestamp - runtime.lastTick
          if (runtime.spent >= runtime.frameMs) {
            const steps = Math.floor(runtime.spent / runtime.frameMs)
            runtime.spent %= runtime.frameMs
            runtime.index = runtime.loop
              ? (runtime.index + steps) % runtime.frames.length
              : Math.min(runtime.index + steps, runtime.frames.length - 1)
            changed = true
          }
        }
        runtime.lastTick = timestamp
      }
      publish()
      return changed
    }

    const click = (input = {}) => {
      const at = nowOf()
      const xRatio = Number.isFinite(input.xRatio) ? Math.min(1, Math.max(0, input.xRatio)) : 0.5
      const yRatio = Number.isFinite(input.yRatio) ? Math.min(1, Math.max(0, input.yRatio)) : 0.5
      // Same hit zones as the native helper: head on top, tail on the right,
      // body otherwise; a double click always rewards a head pat.
      const name = input.double ? 'head_pat' : (yRatio < 0.45 ? 'head_pat' : (xRatio > 0.72 ? 'tail' : 'poke'))
      const played = !reducedMotion && runtime.pulseUntil === 0 && !runtime.overlayClip
        && (runtime.lastInteractionAt === null
          || at - runtime.lastInteractionAt >= OVERLAY_INTERACTION_COOLDOWN_MS)
        && Boolean(clips[name]) && applyClip(name)
      if (played) {
        runtime.overlayClip = name
        runtime.lastInteractionAt = at
      }
      // Speaking is independent of the animation so a click always answers,
      // including with reduced motion or during a cooldown.
      showBubble(input.double ? OVERLAY_COPY.double : OVERLAY_COPY[name], '', at + OVERLAY_BUBBLE_MS)
      publish()
      return played
    }

    const refreshBalance = async (force = false) => {
      if (typeof fetch !== 'function') return ''
      try {
        const response = await fetch(BALANCE_ENDPOINT, { method: force ? 'POST' : 'GET', cache: 'no-store' })
        if (!response.ok) return ''
        const next = formatBalanceChip(await response.json())
        if (next && next !== runtime.balance) {
          runtime.balance = next
          publish()
        }
        return next
      } catch {
        return ''
      }
    }

    return {
      handleMessage,
      advance,
      click,
      refreshBalance,
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      start() {
        if (running) return
        running = true
        // Idle is the resting clip even before the first status snapshot arrives.
        if (!runtime.clip) applyClip('idle')
        publish(true)
        if (typeof requestAnimationFrame !== 'function') return
        const step = (timestamp) => {
          if (!running) return
          advance(timestamp)
          handle = requestAnimationFrame(step)
        }
        handle = requestAnimationFrame(step)
      },
      stop() {
        running = false
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle)
        handle = 0
      },
      snapshot,
    }
  }

  function PetOverlay(props) {
    const config = props?.config ?? {}
    const [view, setView] = useState(null)
    const runtimeRef = useRef(null)
    // No click has happened yet, so the first one is always a single click.
    const lastClickRef = useRef(Number.NEGATIVE_INFINITY)

    useEffect(() => {
      let alive = true
      let runtime = null
      let stream = null
      const begin = (manifest) => {
        if (!alive) return
        runtime = createOverlayRuntime(manifest, { reducedMotion: config.reducedMotion === true })
        runtimeRef.current = runtime
        runtime.subscribe((next) => {
          if (alive) setView(next)
        })
        runtime.start()
        if (config.balanceEnabled !== false) void runtime.refreshBalance()
        if (typeof EventSource !== 'function') return
        try {
          stream = new EventSource(EVENTS_ENDPOINT)
          stream.onmessage = (event) => {
            try {
              runtime?.handleMessage(JSON.parse(event.data))
            } catch {}
          }
        } catch {}
      }
      try {
        if (typeof fetch === 'function') {
          fetch(MANIFEST_ENDPOINT, { cache: 'no-store' })
            .then((response) => (response.ok ? response.json() : Promise.reject(new Error('manifest'))))
            .then(begin)
            .catch(() => {})
        }
      } catch {}
      return () => {
        alive = false
        try {
          stream?.close()
        } catch {}
        runtime?.stop()
        runtimeRef.current = null
      }
    }, [])

    const interact = (event) => {
      const runtime = runtimeRef.current
      if (!runtime) return
      let xRatio = 0.5
      let yRatio = 0.5
      try {
        const target = event?.currentTarget
        const rect = target && typeof target.getBoundingClientRect === 'function' ? target.getBoundingClientRect() : null
        const clientX = Number(event?.clientX)
        const clientY = Number(event?.clientY)
        if (rect && rect.width > 0 && rect.height > 0 && Number.isFinite(clientX) && Number.isFinite(clientY)) {
          xRatio = (clientX - rect.left) / rect.width
          yRatio = (clientY - rect.top) / rect.height
        }
      } catch {}
      const at = Date.now()
      const double = at - lastClickRef.current < OVERLAY_DOUBLE_CLICK_MS
      lastClickRef.current = at
      runtime.click({ xRatio, yRatio, double })
    }

    if (!view || !view.frame) return null
    const scale = Number.isFinite(Number(config.scale))
      ? Math.min(1.4, Math.max(0.55, Number(config.scale)))
      : 1
    const width = Math.round(132 * scale)
    return React.createElement('div', {
      'data-testid': 'dsh-qiling-overlay',
      style: {
        position: 'fixed', right: 16, bottom: 12, zIndex: 2147483000,
        display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6,
        pointerEvents: 'none', userSelect: 'none',
      },
    },
      view.bubble ? React.createElement('div', {
        style: {
          maxWidth: 240, padding: '6px 10px', borderRadius: 12, background: 'rgba(255,255,255,0.96)',
          color: '#1f2328', fontSize: 12, lineHeight: 1.45, textAlign: 'left',
          boxShadow: '0 4px 14px rgba(0,0,0,0.18)', pointerEvents: 'none', whiteSpace: 'pre-wrap',
        },
      },
        React.createElement('div', null, view.bubble.text),
        view.bubble.detail
          ? React.createElement('div', { style: { marginTop: 2, fontSize: 11, opacity: 0.65 } }, view.bubble.detail)
          : null,
      ) : null,
      React.createElement('div', {
        role: 'button', tabIndex: 0, 'aria-label': '器灵桌宠（点击互动）', title: '点我互动',
        onClick: interact,
        onKeyDown: (event) => {
          if (event && (event.key === 'Enter' || event.key === ' ')) interact(event)
        },
        style: { pointerEvents: 'auto', cursor: 'pointer', lineHeight: 0, outline: 'none' },
      },
        React.createElement('img', {
          src: FRAME_ENDPOINT + '?frame=' + encodeURIComponent(view.frame),
          alt: '', 'aria-hidden': true, draggable: false,
          style: {
            width, height: 'auto', display: 'block', userSelect: 'none', opacity: 0.96,
            filter: 'drop-shadow(0 4px 10px rgba(0,0,0,0.25))',
          },
        }),
      ),
      view.balance ? React.createElement('button', {
        type: 'button', title: '点击刷新余额',
        onClick: (event) => {
          try {
            event?.stopPropagation?.()
          } catch {}
          void runtimeRef.current?.refreshBalance(true)
        },
        style: {
          pointerEvents: 'auto', border: 'none', borderRadius: 999, cursor: 'pointer',
          padding: '2px 8px', fontSize: 11, lineHeight: 1.6, maxWidth: 240,
          background: 'rgba(0,0,0,0.06)', color: '#1f2328',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        },
      }, view.balance) : null,
    )
  }

  function registerWebOverlay(ctx, config) {
    const registerOverlay = () => {
      try {
        ctx.slots.register({ name: 'shell.overlay', id: 'dsh-qiling-overlay', order: 999 }, () =>
          React.createElement(PetOverlay, { config }))
      } catch (error) {
        if (typeof console !== 'undefined' && console.error) {
          console.error('[dsh-qiling] failed to register web overlay:', error)
        }
      }
    }
    try {
      ctx.slots.inject('shell.overlay', registerOverlay)
    } catch (error) {
      if (typeof console !== 'undefined' && console.error) {
        console.error('[dsh-qiling] failed to inject overlay slot:', error)
      }
    }
  }

  function apply(ctx) {
    // If DSH changes the slot contract again, fail this card quietly instead of failing the whole
    // WebUI load (that regressed before as 'other plugins stop working').
    // The guard must live INSIDE the inject callback because DSH may invoke
    // it asynchronously, outside any try around the inject() call itself.
    const registerCard = (slot) => () => {
      try {
        ctx.slots.register({
          name: slot, key: 'dsh-qiling', id: 'dsh-qiling', order: 30,
          label: () => '器灵',
          inject: () => ({}),
        }, QilingCard)
      } catch (error) {
        if (typeof console !== 'undefined' && console.error) {
          console.error('[dsh-qiling] failed to register settings card:', error)
        }
      }
    }
    for (const slot of ['plugins.bundle.config', 'settings.plugins.tab', 'settings.plugin.item']) {
      try {
        ctx.slots.inject(slot, registerCard(slot))
      } catch (error) {
        if (typeof console !== 'undefined' && console.error) {
          console.error('[dsh-qiling] failed to inject settings slot:', error)
        }
      }
    }

    // The in-page pet is opt-in; read the local config once at mount. Any
    // failure (endpoint absent, offline host, closed page) just means no pet.
    try {
      fetch(CONFIG_ENDPOINT, { cache: 'no-store' })
        .then((response) => (response.ok ? response.json() : null))
        .then((config) => {
          if (config && config.webOverlay === true) registerWebOverlay(ctx, config)
        })
        .catch(() => {})
    } catch {}
  }

  module.exports = {
    name: 'dsh-qiling-client',
    inject: ['slots'],
    apply,
    // The overlay core is exported for its unit tests: it deliberately has no
    // DOM or React dependency, so frame timing, bubbles and click hit zones can
    // be verified without mounting a component.
    PetOverlay,
    createOverlayRuntime,
    formatBalanceChip,
  }
  return module.exports
} })
