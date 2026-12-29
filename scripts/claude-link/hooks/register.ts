import type { EngineInterface, Register } from 'claude-code'

/** What CCC wants next. `prompt`: the texts of the user or of CCC, with the IDs of what they came from. */
type Order = { op: 'prompt'; ids: string[]; text: string; asUser: boolean } | { op: 'stop' } | { op: 'none' }

/** What the model was told about here. */
const told = new Set<string>()

/** Tells the model which tools and skills it can load. Claude Code lists them for what is typed, but not for a prompt of a plugin until the
 *  first tool was used, so the model would say that it has none. */
async function tellTools($: EngineInterface) {
  const rows = await $.session.messages()
  // A cleared conversation knows nothing of it any more.
  if (!rows.length) told.clear()
  // Claude Code has listed them itself.
  if (rows.some((row) => row.toolUses.length)) return
  const tools = await $.tool.list()
  const line = (name: string, about: string) => '- ' + name + ': ' + (about.split('\n')[0] ?? '').slice(0, 250)
  const fresh = (all: { name: string; description: string }[]) => all.filter(({ name }) => !told.has(name))
  // Without these two the model has every tool in front of it, or may use no skills.
  const loaded = fresh(tools.some((t) => t.name === 'ToolSearch') ? tools.filter((t) => t.mcp) : [])
  const skills = fresh(tools.some((t) => t.name === 'Skill') ? (await $.command.list()).filter((c) => c.source !== 'builtin') : [])
  const text = [
    ...(loaded.length ? ['Further tools of this session. Load one with ToolSearch before you call it:', ...loaded.map((t) => line(t.name, t.description))] : []),
    ...(skills.length ? ['Skills of this session, to be used with the Skill tool:', ...skills.map((c) => line(c.name, c.description))] : []),
  ].join('\n')
  if (!text) return
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
  for (const { name } of [...loaded, ...skills]) told.add(name)
}

const IN_TIMEOUT_MS = 3000
const TASK_STOP_TIMEOUT_MS = 5000
const END_COMMANDS_BUDGET_MS = 10000
type Timer = { promise: Promise<'timeout'>; cancel: () => void }
type Report =
  | { path: 'ended'; turn: string; answer: string; reason: string; at: number }
  | { path: 'entered'; ids: string[] }
  | { path: 'refused'; ids: string[]; unsure?: boolean }

/** Bounds an async call using the hook's own clock-driven timer so a hung tool never wedges turn completion. */
async function bounded<T>(work: Promise<T>, ms: number, after: (ms: number) => Timer): Promise<{ ok: true; value: T } | { ok: false }> {
  if (ms <= 0) return { ok: false }
  const timer = after(ms)
  try {
    return await Promise.race([
      work.then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })),
      timer.promise.then(() => ({ ok: false as const })),
    ])
  } finally {
    timer.cancel()
  }
}

/** Claude Code lets a command go on in the background when a plugin ends its turn. The user has stopped it as well. `ended`: those that were ended before. */
async function endCommands($: EngineInterface, ended: Set<string>, after: (ms: number) => Timer) {
  const deadline = Date.now() + END_COMMANDS_BUDGET_MS
  const msgs = await bounded($.session.messages(), deadline - Date.now(), after)
  if (!msgs.ok) return
  for (const { toolResults = [] } of msgs.value) for (const { result } of toolResults) {
    const { backgroundTaskId: id, backgroundedByTurnAbort: isLeft } = (result ?? {}) as { backgroundTaskId?: string; backgroundedByTurnAbort?: boolean }
    if (!isLeft || !id || ended.has(id)) continue
    const left = deadline - Date.now()
    if (left <= 0) return
    const res = await bounded($.tool.call({ tool: 'TaskStop', task_id: id }), Math.min(TASK_STOP_TIMEOUT_MS, left), after)
    if (res.ok && !(res.value as { isError?: boolean } | null | undefined)?.isError) ended.add(id)
  }
}

/** Asks the CCC server of this computer for the next message, and reports how each turn ends. It decides nothing itself.
 *  Loaded only by CCC, for sessions that CCC started. */
export const register: Register = (on) => {
  let isBusy = false
  let turn: string | undefined
  /** A prompt was handed to Claude, and its turn has not begun. Another turn can begin and end before it. `isIn`: the next one is its own. `isStopped`: the user stopped it before that. */
  let isEntering = false
  let isIn = false
  let isStopped = false
  let inSince: number | undefined
  /** The turns that the user stopped here. */
  const stopped: string[] = []
  const ended = new Set<string>()
  /** Reports waiting to reach CCC in order, before the next message is asked for. */
  const reports: Report[] = []
  let flushing: Promise<boolean> | undefined
  const timers: { at: number; done: () => void }[] = []

  function tickTimers() {
    const now = Date.now()
    for (let i = timers.length - 1; i >= 0; i--) {
      if (now >= timers[i].at) {
        const [{ done }] = timers.splice(i, 1)
        done()
      }
    }
  }
  function after(ms: number): Timer {
    let entry: { at: number; done: () => void } | undefined
    const promise = new Promise<'timeout'>((resolve) => {
      entry = { at: Date.now() + ms, done: () => resolve('timeout') }
      timers.push(entry)
    })
    return {
      promise,
      cancel() {
        if (!entry) return
        const i = timers.indexOf(entry)
        if (i >= 0) timers.splice(i, 1)
        entry = undefined
      },
    }
  }
  function expireIn() {
    if (isIn && turn === undefined && inSince !== undefined && Date.now() - inSince >= IN_TIMEOUT_MS) {
      isEntering = isIn = isStopped = false
      inSince = undefined
      isBusy = false
    }
  }
  function queueReport(item: Report) {
    reports.push(item)
    if (reports.length > 40) reports.splice(0, reports.length - 40)
  }

  /** Tells CCC queued reports in order, oldest first. False: CCC is away or returned 5xx. */
  async function flushReports(send: (path: string, data: object) => Promise<{ status: number }>): Promise<boolean> {
    if (flushing) return flushing
    if (!reports.length) return true
    const own = flushing = (async () => {
      try {
        for (let first = reports[0]; first; first = reports[0]) {
          const body = first.path === 'ended'
            ? { turn: first.turn, answer: first.answer, reason: first.reason, ago: Math.max(0, Date.now() - first.at) }
            : first.path === 'entered'
              ? { ids: first.ids }
              : { ids: first.ids, ...(first.unsure ? { unsure: true } : {}) }
          // A server that fails may take it later. One that refuses it would do so again.
          const { status } = await send(first.path, body)
          if (status >= 500) return false
          if (reports[0] === first) reports.shift()
        }
        return true
      } catch { return false }
    })()
    try { return await own } finally { flushing = undefined }
  }

  function stopping(turnId: string) {
    stopped.push(turnId)
    stopped.splice(0, stopped.length - 20)
    return turnId
  }

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    const url = await $.env.get('CCC_AGENT_URL')
    const key = await $.env.get('CCC_AGENT_KEY')
    if (!url || !key) return result
    let isAsking = false
    const ask = (path: string, data: object, timeoutMs = 5000) => $.http.fetch(url + '/link/' + path, {
      method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: JSON.stringify(data), timeoutMs,
    })
    /** No turn begins with it, so a stop that came meanwhile has nothing left to stop. */
    function dropped(ids: string[], unsure = false) {
      isEntering = isIn = isStopped = false
      inSince = undefined
      isBusy = turn !== undefined
      queueReport({ path: 'refused', ids, ...(unsure ? { unsure: true } : {}) })
      return flushReports(ask)
    }
    async function follow(order: Order) {
      if (order.op === 'stop') {
        if (turn === undefined) {
          if (isEntering) isStopped = true
          else isBusy = false
        } else void $.turn.abort({ turnId: stopping(turn) }).catch(() => undefined)
      }
      if (order.op !== 'prompt') return
      const { ids, text, asUser } = order
      isBusy = true
      isEntering = true
      isIn = isStopped = false
      inSince = undefined
      // The prompt matters more than the list.
      await tellTools($).catch(() => undefined)
      // It waits until the session is idle, so it must not keep a later stop from getting through.
      $.prompt.submit({ text, ...(asUser ? { asUser: true as const } : {}) }).then(
        async (entered) => {
          if (entered.drop === undefined) {
            // It waits for the end of a turn that runs, so one that runs now is its own.
            if (turn === undefined) {
              if (isEntering) { isIn = true; inSince = Date.now() }
            } else {
              isEntering = false
              inSince = undefined
            }
            queueReport({ path: 'entered', ids })
            return flushReports(ask)
          }
          return dropped(ids)
        },
        // It failed, and nobody knows whether before or after it entered.
        () => dropped(ids, true),
      ).catch(() => undefined)
    }
    $.clock.every(300, async () => {
      tickTimers()
      expireIn()
      if (isAsking) return
      isAsking = true
      // CCC answers at once if there is something, and after 20 seconds at the latest.
      try {
        // Queued turn ends and prompt outcomes go before the next message.
        if (!await flushReports(ask)) return
        expireIn()
        const nextTimeoutMs = isIn && turn === undefined && inSince !== undefined
          ? Math.max(500, IN_TIMEOUT_MS - (Date.now() - inSince) + 300)
          : 30000
        const answer = await ask('next', { busy: isBusy }, nextTimeoutMs)
        if (answer.status === 200) await follow(JSON.parse(answer.text) as Order)
      } catch { /* The server is away or restarts. */ } finally { isAsking = false }
    })
    return result
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    isBusy = true
    turn = e.turnId
    if (isIn) { isEntering = isIn = false; inSince = undefined }
    if (isStopped) {
      isStopped = false
      void $.turn.abort({ turnId: stopping(e.turnId) }).catch(() => undefined)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      turn = undefined
      if (stopped.includes(e.turnId)) await endCommands($, ended, after).catch(() => undefined)
      const url = await $.env.get('CCC_AGENT_URL')
      const key = await $.env.get('CCC_AGENT_KEY')
      if (url && key) {
        queueReport({ path: 'ended', turn: e.turnId, answer: e.answer.slice(0, 32000), reason: e.reason, at: Date.now() })
        await flushReports((path, data) => $.http.fetch(url + '/link/' + path, {
          method: 'POST', headers: { Authorization: 'Bearer ' + key }, timeoutMs: 5000, body: JSON.stringify(data),
        }))
      }
      // CCC may have given something new meanwhile.
      isBusy = isEntering || turn !== undefined
    }
    return next(e)
  })
}
