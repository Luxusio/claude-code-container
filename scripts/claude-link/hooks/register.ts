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

/** Claude Code lets a command go on in the background when a plugin ends its turn. The user has stopped it as well. */
async function endCommand($: EngineInterface, result: unknown) {
  const { backgroundTaskId, backgroundedByTurnAbort } = (result ?? {}) as { backgroundTaskId?: string; backgroundedByTurnAbort?: boolean }
  if (backgroundedByTurnAbort && backgroundTaskId) await $.tool.call({ tool: 'TaskStop', task_id: backgroundTaskId }).catch(() => undefined)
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
  /** The turns that the user stopped here. */
  const stopped: string[] = []
  /** How the last turns ended, as far as CCC does not know it yet. The turn tells CCC a report that it had already. */
  const ends: { turn: string; answer: string; reason: string; at: number }[] = []
  let telling: Promise<boolean> | undefined

  /** Tells CCC how turns ended, the oldest first. What it did not take is told again before the next message is asked for. False: CCC is away. */
  async function tellEnds(send: (data: object) => Promise<{ status: number }>): Promise<boolean> {
    // One at a time. The next one starts anew, whatever became of this.
    if (telling) return telling
    if (!ends.length) return true
    const own = telling = (async () => {
      try {
        for (let first = ends[0]; first; first = ends[0]) {
          const { at, ...end } = first
          // How long ago, because the clock of a container can be another one.
          const { status } = await send({ ...end, ago: Math.max(0, Date.now() - at) })
          // A server that fails may take it later. One that refuses it would do so again.
          if (status >= 500) return false
          if (ends[0] === first) ends.shift()
        }
        return true
      } catch { return false }
    })()
    try { return await own } finally { telling = undefined }
  }

  function stopping(turnId: string) {
    stopped.push(turnId)
    stopped.splice(0, stopped.length - 20)
    return turnId
  }
  const isStoppedHere = (turnId: string | undefined) => turnId !== undefined && stopped.includes(turnId)

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const own = e.agentId === undefined ? turn : undefined, answer = await next(e)
    if (isStoppedHere(own)) await endCommand($, answer.result)
    return answer
  })
  on('tool.call', { tool: 'PowerShell' }, async ($, e, next) => {
    const own = e.agentId === undefined ? turn : undefined, answer = await next(e)
    if (isStoppedHere(own)) await endCommand($, answer.result)
    return answer
  })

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
      isBusy = turn !== undefined
      return ask('refused', { ids, ...(unsure ? { unsure } : {}) })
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
      // The prompt matters more than the list.
      await tellTools($).catch(() => undefined)
      // It waits until the session is idle, so it must not keep a later stop from getting through.
      $.prompt.submit({ text, ...(asUser ? { asUser: true as const } : {}) }).then(
        async (entered) => {
          if (entered.drop === undefined) {
            // It waits for the end of a turn that runs, so one that runs now is its own.
            if (turn === undefined) isIn = isEntering
            else isEntering = false
            return ask('entered', { ids })
          }
          return dropped(ids)
        },
        // It failed, and nobody knows whether before or after it entered.
        () => dropped(ids, true),
      ).catch(() => undefined)
    }
    $.clock.every(300, async () => {
      if (isAsking) return
      isAsking = true
      // CCC answers at once if there is something, and after 20 seconds at the latest.
      try {
        // The answer to the last message comes before the next one.
        if (!await tellEnds((data) => ask('ended', data))) return
        const answer = await ask('next', { busy: isBusy }, 30000)
        if (answer.status === 200) await follow(JSON.parse(answer.text) as Order)
      } catch { /* The server is away or restarts. */ } finally { isAsking = false }
    })
    return result
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    isBusy = true
    turn = e.turnId
    if (isIn) isEntering = isIn = false
    if (isStopped) {
      isStopped = false
      void $.turn.abort({ turnId: stopping(e.turnId) }).catch(() => undefined)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      turn = undefined
      const url = await $.env.get('CCC_AGENT_URL')
      const key = await $.env.get('CCC_AGENT_KEY')
      if (url && key) {
        ends.push({ turn: e.turnId, answer: e.answer.slice(0, 32000), reason: e.reason, at: Date.now() })
        ends.splice(0, ends.length - 20)
        await tellEnds((data) => $.http.fetch(url + '/link/ended', {
          method: 'POST', headers: { Authorization: 'Bearer ' + key }, timeoutMs: 5000, body: JSON.stringify(data),
        }))
      }
      // CCC may have given something new meanwhile.
      isBusy = isEntering || turn !== undefined
    }
    return next(e)
  })
}
