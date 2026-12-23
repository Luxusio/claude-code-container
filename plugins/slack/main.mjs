// The parts that CCC itself uses: sending steps, a reading step, and the start by a new message.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { all, ask, authors, escape, linkTo, problem, readable } from "./client.mjs";

const mark = "ccc_message", hour = 3600;
const channelId = { type: "string", pattern: "^[CGD][A-Z0-9]{5,20}$", title: "채널 ID" };
const time = { type: "string", pattern: "^\\d{9,12}\\.\\d{6}$" };
const text = { type: "string", title: "내용", minLength: 1, maxLength: 20000 };
const sent = { type: "object", properties: { channel: { type: "string" }, ts: { type: "string" }, link: { type: "string" }, skipped: { type: "boolean" } }, required: ["channel", "ts", "link"] };
const pause = (ms, signal) => new Promise(done => {
    const end = () => { clearTimeout(timer); signal.removeEventListener("abort", end); done(); };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
    if (signal.aborted) end();
});

/** @param {import("@ccc/plugin-sdk").PluginContext} context */
export function activate(context) {
    /** Who the bot is. Asked once for each token. @type {{key: string, who: Promise<any>} | undefined} */
    let self;
    function whoami(signal) {
        const { token, url } = context.settings, key = token + "\n" + url;
        if (self?.key !== key) {
            const mine = self = { key, who: ask(context.settings, "auth.test") };
            mine.who.catch(() => { if (self === mine) self = undefined; });
        }
        return Promise.race([self.who, new Promise((_, refuse) => signal?.addEventListener("abort", () => refuse(signal.reason), { once: true }))]);
    }
    const isOwn = (me, m) => m.user === me.user_id || (me.bot_id && m.bot_id === me.bot_id);
    const output = (me, channel, ts, more) => ({ output: { channel, ts, link: linkTo(me.url, channel, ts), ...more } });

    async function post({ channel, thread, text: body }, { requestId, run, signal }) {
        // Asked before, so that nothing can fail between the message and its answer.
        const me = await whoami(signal);
        let answer;
        try {
            answer = await ask(context.settings, "chat.postMessage", {
                channel, thread_ts: thread, text: escape(body), unfurl_links: false, unfurl_media: false,
                // Only these random IDs. They tell later whether a message whose answer was lost has arrived.
                metadata: { event_type: mark, event_payload: { request: requestId, run } },
            }, { signal, write: true });
        } catch (error) {
            if (error.code === "limited") return { wait: { reason: "limit", key: "slack", until: Date.now() + error.seconds * 1000 } };
            throw error;
        }
        return output(me, answer.channel, answer.ts);
    }
    const payload = m => m.metadata?.event_type === mark ? m.metadata.event_payload : undefined;
    /** Looks for the message of this request. Unless everything was read, its absence proves nothing. */
    async function arrived(method, input, { requestId, signal }) {
        // Slack may list a new message a moment later.
        await pause(2000, signal);
        const { found, more } = await all(context.settings, method, { ...input, include_all_metadata: true }, "messages", { signal });
        const mine = found.find(m => payload(m)?.request === requestId);
        return mine ? output(await whoami(signal), input.channel, mine.ts) : more ? undefined : "not-done";
    }

    context.register("steps", {
        id: "send", title: "Slack에 보내기", effect: "write",
        input: { type: "object", additionalProperties: false, required: ["to", "text"], properties: {
            to: { type: "string", pattern: "^[CGDUW][A-Z0-9]{5,20}$", title: "받는 곳", description: "채널 ID(C…) 또는 사용자 ID(U…). 사용자 ID면 봇이 DM으로 보냅니다" }, text } },
        output: sent,
        async preview({ to, text: body }) { return { to, text: body }; },
        execute: ({ to, text: body }, step) => post({ channel: to, text: body }, step),
        // Reading a direct message needs more rights than this app asks for. The user is asked instead.
        reconcile: async ({ to }, step) => /^[UWD]/.test(to) ? undefined : arrived("conversations.history", { channel: to }, step),
    });
    context.register("steps", {
        id: "reply", title: "Slack 스레드에 답글", effect: "write",
        input: { type: "object", additionalProperties: false, required: ["channel", "thread", "text"], properties: {
            channel: channelId, thread: { ...time, title: "스레드", "x-ccc-from": ["ts"], description: "첫 글의 시각 값(ts)" }, text,
            once: { type: "boolean", title: "이미 답했으면 건너뛰기", description: "같은 봇이 다른 실행에서 답한 스레드에는 쓰지 않습니다. 기본은 켜짐" } } },
        output: sent,
        async preview({ channel, thread, text: body }) { return { channel, thread, text: body }; },
        async execute({ channel, thread, text: body, once = true }, step) {
            if (once) {
                const { found } = await all(context.settings, "conversations.replies", { channel, ts: thread, include_all_metadata: true }, "messages", { signal: step.signal });
                const me = await whoami(step.signal), other = found.find(m => m.ts !== thread && isOwn(me, m) && payload(m) && payload(m).run !== step.run);
                if (other) return output(me, channel, other.ts, { skipped: true });
            }
            return post({ channel, thread, text: body }, step);
        },
        reconcile: ({ channel, thread }, step) => arrived("conversations.replies", { channel, ts: thread }, step),
    });
    context.register("steps", {
        id: "thread", title: "Slack 스레드 읽기", effect: "read",
        input: { type: "object", additionalProperties: false, required: ["channel", "thread"], properties: { channel: channelId, thread: { ...time, title: "스레드", "x-ccc-from": ["ts"] } } },
        output: { type: "object", properties: { text: { type: "string" }, count: { type: "number" } }, required: ["text", "count"] },
        async execute({ channel, thread }, { signal }) {
            const { found } = await all(context.settings, "conversations.replies", { channel, ts: thread }, "messages", { signal });
            return { output: { text: found.map(m => (m.user ?? m.bot_id ?? "?") + ": " + readable(m).text).join("\n\n").slice(0, 19000), count: found.length } };
        },
    });

    /** How far each start has read. The process may end at any time, so it is a file. */
    const owner = randomUUID(), watched = new Map();
    const place = settings => "read-" + createHash("sha256").update(JSON.stringify([settings.channel, settings.from, settings.contains, settings.without])).digest("hex").slice(0, 24) + ".json";
    const load = file => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; } };
    function save(file, at) {
        writeFileSync(file + "." + owner, JSON.stringify({ at, owner }), { mode: 0o600 });
        renameSync(file + "." + owner, file);
    }
    const words = value => String(value ?? "").split(",").map(w => w.trim()).filter(Boolean);

    context.register("triggers", {
        id: "message", title: "Slack 채널에 새 글이 올라오면",
        settings: [
            { key: "channel", title: "채널 ID", type: "text", address: false, description: "C로 시작하는 값. 봇이 초대된 채널이어야 합니다" },
            { key: "from", title: "글쓴이", type: "text", address: false, description: "앱, 봇, 사용자의 ID를 쉼표로 나눠 적습니다. 채널의 모두면 *" },
            { key: "contains", title: "들어 있어야 할 말", type: "text", address: false, description: "쉼표로 나눈 것 가운데 하나. 비우면 모든 글" },
            { key: "without", title: "있으면 시작하지 않을 말", type: "text", address: false, description: "예: 해결됨, Resolved" },
        ],
        output: { type: "object", required: ["channel", "ts", "author", "text", "link", "fields"], properties: {
            channel: { type: "string", title: "채널 ID" }, ts: { type: "string", title: "스레드 (답글을 달 곳)" }, author: { type: "string", title: "글쓴이 ID" },
            text: { type: "string", title: "글" }, link: { type: "string", title: "Slack 링크" }, fields: { type: "object", title: "Alert의 칸" } } },
        watch(settings, emit, signal) {
            const channel = String(settings.channel ?? "").trim(), from = words(settings.from), contains = words(settings.contains), without = words(settings.without);
            if (!/^[CG][A-Z0-9]{5,20}$/.test(channel)) throw problem("invalid", "Slack 채널 ID를 입력하세요. C로 시작합니다.");
            // Whoever can write there can start work on this computer.
            if (!from.length) throw problem("invalid", "누구의 글로 시작할지 정하세요. 채널의 모두면 *를 적습니다.");
            const file = place(settings), me = {};
            watched.set(file, me);
            const has = (list, value) => list.some(w => value.toLowerCase().includes(w.toLowerCase()));
            async function follow() {
                // The first time only what comes from now on counts.
                let at = load(file)?.at ?? (Date.now() / 1000).toFixed(6), failures = 0;
                save(file, at);
                while (!signal.aborted) {
                    let rest = 10;
                    try {
                        const bot = await whoami(signal);
                        const { found } = await all(context.settings, "conversations.history", { channel, oldest: at }, "messages", { signal, pages: 10 });
                        const old = (Date.now() / 1000 - hour).toFixed(6);
                        let late = 0;
                        for (const m of found.filter(m => m.ts > at).sort((a, b) => a.ts < b.ts ? -1 : 1)) {
                            if (signal.aborted) return;
                            const isMessage = !m.subtype || ["bot_message", "file_share", "thread_broadcast"].includes(m.subtype);
                            if (isMessage && !isOwn(bot, m) && (from.includes("*") || authors(m).some(id => from.includes(id)))) {
                                const { text: body, fields } = readable(m);
                                if ((!contains.length || has(contains, body)) && !has(without, body)) {
                                    if (m.ts < old) late++;
                                    else emit({ id: channel + ":" + m.ts, data: { channel, ts: m.thread_ts ?? m.ts, author: authors(m)[0] ?? "", text: body, link: linkTo(bot.url, channel, m.ts), fields } });
                                }
                            }
                            at = m.ts;
                        }
                        save(file, at);
                        if (late) await told("late:" + file, "completed", "Slack에 1시간 넘게 지난 글 " + late + "개가 있습니다", "CCC가 쉬는 동안 온 글이라 자동으로 시작하지 않았습니다: " + linkTo(bot.url, channel, at));
                        failures = 0;
                    } catch (error) {
                        if (signal.aborted) return;
                        failures++;
                        rest = error.seconds ?? Math.min(300, 10 * 2 ** failures);
                        // A short break passes by itself. Being refused does not.
                        if (failures === (["unreachable", "limited"].includes(error.code) ? 6 : 1)) await told("read:" + channel, "failed", "Slack 채널을 읽지 못하고 있습니다", error.message);
                    }
                    // Slack allows about 50 requests a minute for all channels together.
                    await pause(Math.max(rest, watched.size * 2) * 1000, signal);
                }
            }
            const told = (key, kind, title, more) => context.call("notices.raise", { key, kind, title, text: more }).catch(error => console.error(error));
            void follow().catch(error => console.error(error));
            signal.addEventListener("abort", () => {
                if (watched.get(file) === me) watched.delete(file);
                // Turned off by the user: what is written meanwhile starts nothing later. When CCC or this version ends instead, the place is kept.
                setTimeout(() => { if (!context.signal.aborted && !watched.has(file) && load(file)?.owner === owner) rmSync(file, { force: true }); }, 5000).unref();
            }, { once: true });
        },
    });
}
