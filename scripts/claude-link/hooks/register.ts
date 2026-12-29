import type { EngineInterface, Register } from 'claude-code'

/** What CCC wants next. `prompt`: the texts of the user or of CCC, with the IDs of what they came from. */
type Order = { op: 'prompt'; ids: string[]; text: string; asUser: boolean } | { op: 'stop' } | { op: 'none' }

/** What the model was told about here. */
const told = new Set<string>()
/** The output style that it was told last, which is the one that counts for it. */
let toldStyle = ''

/** A folder may hold links that lead back up, so looking through it needs an end. */
const maxDepth = 4, maxFolders = 100, maxFiles = 300
/** So long the prompt of the user waits for the list of what the session has. */
const setupMs = 5000

/** One value of the lines between `---` at the top of a file. It may go on in indented lines. */
function valueOf(head: string, key: string) {
  const [, value = ''] = new RegExp('^' + key + ':[ \\t]*(.*(?:\\n[ \\t]+.*)*)', 'm').exec(head) ?? []
  return value.replace(/^[|>][+-]?(?=\s)/, '').replace(/\s+/g, ' ').trim().replace(/^(["'])(.*)\1$/, '$2')
}

/** What the user and the project put into this folder of their settings. The project comes first, because its files count before those of the user. */
async function filesIn($: EngineInterface, folder: string, isOver: () => boolean) {
  const home = (await $.env.get('CLAUDE_CONFIG_DIR')) || (await $.env.get('HOME') || await $.env.get('USERPROFILE')) + '/.claude'
  const found: { name: string; about: string; text: string }[] = []
  const folders = ['.claude/' + folder, home + '/' + folder].map((path) => ({ path, depth: 0 }))
  let files = 0
  for (const { path, depth } of folders) {
    // Either may be missing.
    const entries = await $.fs.list(path).catch(() => [])
    for (const { name: file, kind } of entries) {
      if (isOver()) return found
      if (kind !== 'file') {
        if (depth < maxDepth && folders.length < maxFolders) folders.push({ path: path + '/' + file, depth: depth + 1 })
      } else if (file.endsWith('.md') && files++ < maxFiles) {
        const text = (await $.fs.read(path + '/' + file).catch(() => '')).replace(/\r\n/g, '\n')
        const [top = '', head = ''] = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text) ?? []
        const name = valueOf(head, 'name') || file.slice(0, -3)
        if (!found.some((f) => f.name === name)) found.push({ name, about: valueOf(head, 'description'), text: text.slice(top.length).trim() })
      }
    }
  }
  return found
}

/** The output style that the user chose. Of one that is not in a file, only its name can be told. */
async function styleOf($: EngineInterface, isOver: () => boolean) {
  const name = await $.settings.read({ key: 'outputStyle' })
  if (typeof name !== 'string' || !name || name === 'default' || toldStyle === name) return undefined
  const own = (await filesIn($, 'output-styles', isOver)).find((f) => f.name === name)
  return { name, text: 'The user chose this output style for all your answers: ' + name + (own?.text ? '\n' + own.text : '') }
}

/** Tells the model which tools, skills and agents it can use, and how the user wants its answers. Claude Code does that for what is typed, but
 *  not for a prompt of a plugin until the first tool was used, so the model would say that it has none and answer in its own style. */
async function tellSetup($: EngineInterface, isOver: () => boolean) {
  const rows = await $.session.messages()
  // A cleared conversation knows nothing of it any more.
  if (!rows.length) {
    told.clear()
    toldStyle = ''
  }
  // Claude Code has listed them itself.
  if (rows.some((row) => row.toolUses.length)) return
  const tools = await $.tool.list()
  const line = (name: string, about: string) => '- ' + name + ': ' + (about.split('\n')[0] ?? '').slice(0, 250)
  const fresh = (all: { name: string; description: string }[]) => all.filter(({ name }) => !told.has(name))
  // Without these two the model has every tool in front of it, or may use no skills.
  const loaded = fresh(tools.some((t) => t.name === 'ToolSearch') ? tools.filter((t) => t.mcp) : [])
  const skills = fresh(tools.some((t) => t.name === 'Skill') ? (await $.command.list()).filter((c) => c.source !== 'builtin') : [])
  const agents = tools.some((t) => t.name === 'Agent') ? (await filesIn($, 'agents', isOver).catch(() => [])).filter((a) => a.about && !told.has('agent ' + a.name)) : []
  const style = await styleOf($, isOver).catch(() => undefined)
  const text = [
    ...(style ? [style.text] : []),
    ...(loaded.length ? ['Further tools of this session. Load one with ToolSearch before you call it:', ...loaded.map((t) => line(t.name, t.description))] : []),
    ...(skills.length ? ['Skills of this session, to be used with the Skill tool:', ...skills.map((c) => line(c.name, c.description))] : []),
    ...(agents.length ? ['Agent types of the user, for the Agent tool:', ...agents.map((a) => line(a.name, a.about))] : []),
  ].join('\n')
  // Said later, it would stand behind the prompt. The next prompt brings it.
  if (!text || isOver()) return
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
  for (const { name } of [...loaded, ...skills]) told.add(name)
  for (const { name } of agents) told.add('agent ' + name)
  if (style) toldStyle = style.name
}

/** Commands of the running turn: what ends one, and when it is over. */
const commands = new Map<() => void, Promise<unknown>>()
/** So long the end of a turn waits for the end of its commands. */
const commandMs = 1000

/** Ends a turn as Esc does. For a plugin Claude Code writes no mark into the conversation, so the page could not tell that the user stopped it. The model does not read this one. */
async function stopTurn($: EngineInterface, turnId: string) {
  // Claude Code ends them with the turn when the user presses Esc, but for a plugin it lets them go on in the background.
  const over = [...commands.values()]
  for (const end of commands.keys()) end()
  if (over.length) await Promise.race([Promise.allSettled(over), $.clock.sleep(commandMs)])
  await $.turn.abort({ turnId })
  await $.session.append({ message: { type: 'system', name: 'ccc-link.stopped', content: [{ type: 'text', text: 'Stopped by the user in CCC' }] } })
}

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
    /** Lets a prompt go that has waited long enough for `tellSetup`. */
    let hurry: (() => void) | undefined
    const ask = (path: string, data: object, timeoutMs = 5000) => $.http.fetch(url + '/link/' + path, {
      method: 'POST', headers: { Authorization: 'Bearer ' + key }, body: JSON.stringify(data), timeoutMs,
    })
    /** No turn begins with it, so a stop that came meanwhile has nothing left to stop. */
    function dropped(ids: string[], unsure = false) {
      isBusy = isEntering = isStopped = false
      return ask('refused', { ids, ...(unsure ? { unsure } : {}) })
    }
    async function follow(order: Order) {
      if (order.op === 'stop') {
        if (turn === undefined) {
          if (isEntering) isStopped = true
          else isBusy = false
        } else void stopTurn($, turn).catch(() => undefined)
      }
      if (order.op !== 'prompt') return
      const { ids, text, asUser } = order
      isBusy = true
      isEntering = true
      isStopped = false
      prompts++
      // The prompt matters more than the list.
      const until = Date.now() + setupMs
      const isOver = () => Date.now() >= until
      await Promise.race([tellSetup($, isOver).catch(() => undefined), new Promise<void>((done) => { hurry = () => { if (isOver()) done() } })])
      hurry = undefined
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
      if (isAsking) return hurry?.()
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

  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    // Agents in the background outlive the turn, and their commands with them.
    if (e.agentId !== undefined) return next(e)
    let end = () => undefined as void
    const stopped = new Promise<{ deny: string }>((done) => { end = () => { done({ deny: 'The user stopped this command.' }) } }), run = next(e)
    commands.set(end, run)
    // An answer before the command is over ends the command.
    try { return await Promise.race([run, stopped]) } finally { commands.delete(end) }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    // A turn of what the user typed, or started Claude with, begins while the question of an idle session is still open.
    const isNews = !isBusy
    isBusy = true
    turn = e.turnId
    isEntering = false
    if (isStopped) {
      isStopped = false
      void stopTurn($, e.turnId).catch(() => undefined)
    }
    const url = isNews ? await $.env.get('CCC_AGENT_URL') : undefined
    const key = isNews ? await $.env.get('CCC_AGENT_KEY') : undefined
    // The turn does not wait for it. If it is lost, the next question says the same.
    if (url && key) void $.http.fetch(url + '/link/begun', { method: 'POST', headers: { Authorization: 'Bearer ' + key }, timeoutMs: 5000, body: '{}' }).catch(() => undefined)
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
