import type { Register } from 'claude-code'

/** What CCC wants next. `prompt`: the texts of the user or of CCC, with the IDs of what they came from. */
type Order = { op: 'prompt'; ids: string[]; text: string; asUser: boolean } | { op: 'stop' } | { op: 'none' }

/** Asks the CCC server of this computer for the next message, and reports how each turn ends. It decides nothing itself.
 *  Loaded only by CCC, for sessions that CCC started. */
export const register: Register = (on) => {
  let isBusy = false
  let turn: string | undefined
  /** A prompt was handed to Claude, and its turn has not begun. `isStopped`: the user stopped it before that. */
  let isEntering = false
  let isStopped = false
  /** How the last turns ended, as far as CCC does not know it yet. The turn tells CCC a report that it had already. */
  const ends: { turn: string; answer: string; reason: string }[] = []
  let telling: Promise<boolean> | undefined
  /** Tells whether CCC gave something new while the end of a turn was reported. */
  let prompts = 0

  /** Tells CCC how turns ended, the oldest first. What it did not take is told again before the next message is asked for. False: CCC is away. */
  async function tellEnds(send: (data: object) => Promise<{ status: number }>): Promise<boolean> {
    // One at a time. The next one starts anew, whatever became of this.
    if (telling) return telling
    if (!ends.length) return true
    const own = telling = (async () => {
      try {
        for (let first = ends[0]; first; first = ends[0]) {
          const { status } = await send(first)
          // A server that fails may take it later. One that refuses it would do so again.
          if (status >= 500) return false
          if (ends[0] === first) ends.shift()
        }
        return true
      } catch { return false }
    })()
    try { return await own } finally { telling = undefined }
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
      isBusy = isEntering = isStopped = false
      return ask('refused', { ids, ...(unsure ? { unsure } : {}) })
    }
    function follow(order: Order) {
      if (order.op === 'stop') {
        if (turn === undefined) {
          if (isEntering) isStopped = true
          else isBusy = false
        } else void $.turn.abort({ turnId: turn }).catch(() => undefined)
      }
      if (order.op !== 'prompt') return
      const { ids, text, asUser } = order
      isBusy = true
      isEntering = true
      isStopped = false
      prompts++
      // It waits until the session is idle, so it must not keep a later stop from getting through.
      $.prompt.submit({ text, ...(asUser ? { asUser: true as const } : {}) }).then(
        async (entered) => {
          if (entered.drop === undefined) return ask('entered', { ids })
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
        if (answer.status === 200) follow(JSON.parse(answer.text) as Order)
      } catch { /* The server is away or restarts. */ } finally { isAsking = false }
    })
    return result
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    isBusy = true
    turn = e.turnId
    isEntering = false
    if (isStopped) {
      isStopped = false
      void $.turn.abort({ turnId: e.turnId }).catch(() => undefined)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      const before = prompts
      turn = undefined
      const url = await $.env.get('CCC_AGENT_URL')
      const key = await $.env.get('CCC_AGENT_KEY')
      if (url && key) {
        ends.push({ turn: e.turnId, answer: e.answer.slice(0, 32000), reason: e.reason })
        ends.splice(0, ends.length - 20)
        await tellEnds((data) => $.http.fetch(url + '/link/ended', {
          method: 'POST', headers: { Authorization: 'Bearer ' + key }, timeoutMs: 5000, body: JSON.stringify(data),
        }))
      }
      if (prompts === before) isBusy = false
    }
    return next(e)
  })
}
