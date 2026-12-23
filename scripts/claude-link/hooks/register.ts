import type { Register } from 'claude-code'

/** What CCC wants next. `prompt`: the texts of the user or of CCC, with the IDs of what they came from. */
type Order = { op: 'prompt'; ids: string[]; text: string; asUser: boolean } | { op: 'stop' } | { op: 'none' }

/** Asks the CCC server of this computer for the next message, and reports how each turn ends. It decides nothing itself.
 *  Loaded only by CCC, for sessions that CCC started. */
export const register: Register = (on) => {
  let isBusy = false
  let turn: string | undefined
  /** Tells whether CCC gave something new while the end of a turn was reported. */
  let prompts = 0

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    const url = await $.env.get('CCC_AGENT_URL')
    const key = await $.env.get('CCC_AGENT_KEY')
    if (!url || !key) return result
    let isAsking = false
    const ask = (path: string, data: object, timeoutMs = 5000) => $.http.fetch(url + '/link/' + path, {
      method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: JSON.stringify(data), timeoutMs,
    })
    function follow(order: Order) {
      if (order.op === 'stop') {
        if (turn === undefined) isBusy = false
        else void $.turn.abort({ turnId: turn }).catch(() => undefined)
      }
      if (order.op !== 'prompt') return
      const { ids, text, asUser } = order
      isBusy = true
      prompts++
      // It waits until the session is idle, so it must not keep a later stop from getting through.
      $.prompt.submit({ text, ...(asUser ? { asUser: true as const } : {}) }).then(
        async (entered) => {
          if (entered.drop === undefined) return ask('entered', { ids })
          isBusy = false
          return ask('refused', { ids })
        },
        async () => { isBusy = false; return ask('refused', { ids }) },
      ).catch(() => undefined)
    }
    $.clock.every(300, async () => {
      if (isAsking) return
      isAsking = true
      // CCC answers at once if there is something, and after 20 seconds at the latest.
      try {
        const answer = await ask('next', { busy: isBusy }, 30000)
        if (answer.status === 200) follow(JSON.parse(answer.text) as Order)
      } catch { /* The server is away or restarts. */ } finally { isAsking = false }
    })
    return result
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) { isBusy = true; turn = e.turnId }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      const before = prompts
      turn = undefined
      const url = await $.env.get('CCC_AGENT_URL')
      const key = await $.env.get('CCC_AGENT_KEY')
      if (url && key) await $.http.fetch(url + '/link/ended', {
        method: 'POST', headers: { Authorization: 'Bearer ' + key }, timeoutMs: 5000,
        body: JSON.stringify({ answer: e.answer.slice(0, 32000), reason: e.reason }),
      }).catch(() => undefined)
      if (prompts === before) isBusy = false
    }
    return next(e)
  })
}
