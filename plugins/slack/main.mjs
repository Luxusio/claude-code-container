// The parts that CCC itself uses: sending steps, a reading step, and the start by a new message.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { all, ask, authors, escape, linkTo, problem, readable } from "./client.mjs";

const mark = "ccc_message", hour = 3600;
/** Seconds that a start looks back when it begins again. */
const again = 600;
const channelId = { type: "string", pattern: "^[CGD][A-Z0-9]{5,20}$", title: "채널", "x-ccc-choices": "slack/channel" };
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
    async function whoami(signal) {
        const { token, url } = context.settings, key = token + "\n" + url;
        if (self?.key !== key) {
            const mine = self = { key, who: ask(context.settings, "auth.test") };
            mine.who.catch(() => { if (self === mine) self = undefined; });
        }
        let end;
        const ended = new Promise((_, refuse) => { end = () => refuse(signal.reason); signal?.addEventListener("abort", end); });
        // The signal of a trigger lives as long as its rule.
        try { return await Promise.race([self.who, ended]); } finally { signal?.removeEventListener("abort", end); }
    }
    const isOwn = (me, m) => m.user === me.user_id || (me.bot_id && m.bot_id === me.bot_id);
    const output = (me, channel, ts, more) => ({ output: { channel, ts, link: linkTo(me.url, channel, ts), ...more } });

    /** Every request of a step can meet the limit of Slack, also one that reads. */
    const patient = execute => async (input, step) => {
        try { return await execute(input, step); } catch (error) {
            if (error.code === "limited") return { wait: { reason: "limit", key: "slack", until: Date.now() + error.seconds * 1000 } };
            throw error;
        }
    };
    async function post({ channel, thread, text: body }, { requestId, run, signal }) {
        // Asked before, so that nothing can fail between the message and its answer.
        const me = await whoami(signal);
        const answer = await ask(context.settings, "chat.postMessage", {
            channel, thread_ts: thread, text: escape(body), unfurl_links: false, unfurl_media: false,
            // Only these random IDs. They tell later whether a message whose answer was lost has arrived.
            metadata: { event_type: mark, event_payload: { request: requestId, run } },
        }, { signal, write: true });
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
            to: { type: "string", pattern: "^[CGDUW][A-Z0-9]{5,20}$", title: "받는 곳", "x-ccc-choices": "slack/place", description: "사람을 고르면 봇이 DM으로 보냅니다" }, text } },
        output: sent,
        async preview({ to, text: body }) { return { to, text: body }; },
        execute: patient(({ to, text: body }, step) => post({ channel: to, text: body }, step)),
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
        execute: patient(async ({ channel, thread, text: body, once = true }, step) => {
            if (once) {
                const { found } = await all(context.settings, "conversations.replies", { channel, ts: thread, include_all_metadata: true }, "messages", { signal: step.signal });
                const me = await whoami(step.signal), other = found.find(m => m.ts !== thread && isOwn(me, m) && payload(m) && payload(m).run !== step.run);
                if (other) return output(me, channel, other.ts, { skipped: true });
            }
            return post({ channel, thread, text: body }, step);
        }),
        reconcile: ({ channel, thread }, step) => arrived("conversations.replies", { channel, ts: thread }, step),
    });
    /** The first message says what it is about, the newest ones where it stands. Slack lists the oldest first. */
    function shortened(said, more) {
        const most = 19000, whole = said.join("\n\n"), unread = more ? "\n\n(답글이 너무 많아 최신 답글은 읽지 못했습니다)" : "";
        if (whole.length + unread.length <= most) return { text: whole + unread, cut: more };
        const begin = (text, length) => text.length > length ? text.slice(0, length) + "\n(뒤는 줄였습니다)" : text;
        const [first, ...rest] = said, top = begin(first, 6000), newest = [];
        // 100 for the words about what is missing.
        let room = most - top.length - unread.length - 100;
        while (rest.length && (!newest.length || rest.at(-1).length + 2 <= room)) {
            newest.unshift(begin(rest.pop(), room));
            room -= newest[0].length + 2;
        }
        return { text: [top, ...(rest.length ? ["(가운데 답글 " + rest.length + "개는 줄였습니다)"] : []), ...newest].join("\n\n") + unread, cut: true };
    }
    context.register("steps", {
        id: "thread", title: "Slack 스레드 읽기", effect: "read",
        input: { type: "object", additionalProperties: false, required: ["channel", "thread"], properties: { channel: channelId, thread: { ...time, title: "스레드", "x-ccc-from": ["ts"] } } },
        output: { type: "object", properties: { text: { type: "string" }, count: { type: "number" }, cut: { type: "boolean" } }, required: ["text", "count"] },
        execute: patient(async ({ channel, thread }, { signal }) => {
            const { found, more } = await all(context.settings, "conversations.replies", { channel, ts: thread }, "messages", { signal });
            return { output: { ...shortened(found.map(m => (m.user ?? m.bot_id ?? "?") + ": " + readable(m).text), more), count: found.length } };
        }),
    });

    /** Names change and IDs do not, so rules keep the ID and the page asks here for the name. */
    const channels = async signal => (await all(context.settings, "users.conversations", { types: "public_channel,private_channel", exclude_archived: true }, "channels", { signal, pages: 25 })).found
        .map(c => ({ value: c.id, label: (c.is_private ? "🔒 " : "#") + c.name })).sort((a, b) => a.label.localeCompare(b.label));
    const nameOf = u => u.profile?.display_name || u.real_name || u.name;
    const people = async signal => (await all(context.settings, "users.list", {}, "members", { signal, pages: 25 })).found.filter(u => !u.deleted && nameOf(u));
    context.register("choices", { id: "channel", title: "Slack 채널", list: (_given, signal) => channels(signal) });
    context.register("choices", { id: "place", title: "Slack 채널과 사람", async list(_given, signal) {
        const [places, persons] = await Promise.all([channels(signal), people(signal)]);
        return [...places, ...persons.filter(u => !u.is_bot && u.id !== "USLACKBOT").map(u => ({ value: u.id, label: nameOf(u) + " (DM)" }))];
    } });
    context.register("choices", { id: "author", title: "Slack 채널의 글쓴이", uses: ["channel"], async list({ channel }, signal) {
        const everybody = { value: "*", label: "채널의 모두" };
        if (typeof channel !== "string" || !/^[CG][A-Z0-9]{5,20}$/.test(channel)) return [everybody];
        const [{ found }, persons] = await Promise.all([all(context.settings, "conversations.history", { channel }, "messages", { signal, pages: 2 }), people(signal)]), seen = new Map();
        for (const m of found) {
            // The app stays the same when its bot is installed again.
            const app = m.app_id ?? m.bot_profile?.app_id ?? m.bot_id, id = app ?? m.user, person = persons.find(u => u.id === m.user);
            if (id && !seen.has(id)) seen.set(id, app ? (m.username || m.bot_profile?.name || (person && nameOf(person)) || id) + " (앱)" : person ? nameOf(person) : id);
        }
        return [everybody, ...[...seen].map(([value, label]) => ({ value, label }))];
    } });

    /** How far each start has read. The process may end at any time, so it is a file. */
    const owner = randomUUID(), watched = new Map();
    const place = settings => "read-" + createHash("sha256").update(JSON.stringify([settings.channel, settings.from, settings.contains, settings.without])).digest("hex").slice(0, 24) + ".json";
    const load = file => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return undefined; } };
    function save(file, at, late) {
        writeFileSync(file + "." + owner, JSON.stringify({ at, late, owner }), { mode: 0o600 });
        renameSync(file + "." + owner, file);
    }
    const words = value => String(value ?? "").split(",").map(w => w.trim()).filter(Boolean);

    /** Which messages of which channel a start means. */
    function wanted(settings) {
        const channel = String(settings.channel ?? "").trim(), from = words(settings.from), contains = words(settings.contains), without = words(settings.without);
        if (!/^[CG][A-Z0-9]{5,20}$/.test(channel)) throw problem("invalid", "Slack 채널을 고르세요.");
        // Whoever can write there can start work on this computer.
        if (!from.length) throw problem("invalid", "누구의 글로 시작할지 고르세요.");
        const has = (list, value) => list.some(w => value.toLowerCase().includes(w.toLowerCase()));
        /** The event for a message, or nothing if it is not meant. */
        return { channel, fits(bot, m) {
            const isMessage = !m.subtype || ["bot_message", "file_share", "thread_broadcast"].includes(m.subtype);
            if (!isMessage || isOwn(bot, m) || !from.includes("*") && !authors(m).some(id => from.includes(id))) return undefined;
            const { text: body, fields } = readable(m);
            if (contains.length && !has(contains, body) || has(without, body)) return undefined;
            return { id: channel + ":" + m.ts, at: Math.round(Number(m.ts) * 1000), data: { channel, ts: m.thread_ts ?? m.ts, author: authors(m)[0] ?? "", text: body, link: linkTo(bot.url, channel, m.ts), fields } };
        } };
    }

    context.register("triggers", {
        id: "message", title: "Slack 채널에 새 글이 올라오면",
        settings: [
            { key: "channel", title: "채널", type: "text", address: false, choicesFrom: "slack/channel", description: "봇이 초대된 채널" },
            { key: "from", title: "글쓴이", type: "text", address: false, choicesFrom: "slack/author", description: "이 앱이나 사람의 글에서만 시작합니다" },
            { key: "contains", title: "들어 있어야 할 말", type: "text", address: false, description: "쉼표로 나눈 것 가운데 하나. 비우면 모든 글" },
            { key: "without", title: "있으면 시작하지 않을 말", type: "text", address: false, description: "예: 해결됨, Resolved" },
        ],
        output: { type: "object", required: ["channel", "ts", "author", "text", "link", "fields"], properties: {
            channel: { type: "string", title: "채널" }, ts: { type: "string", title: "스레드 (답글을 달 곳)" }, author: { type: "string", title: "글쓴이" },
            text: { type: "string", title: "글" }, link: { type: "string", title: "Slack 링크" }, fields: { type: "object", title: "Alert의 칸" } } },
        async past(settings, limit, signal) {
            const { channel, fits } = wanted(settings), bot = await whoami(signal), { found } = await all(context.settings, "conversations.history", { channel }, "messages", { signal });
            return found.flatMap(m => fits(bot, m) ?? []).slice(0, limit);
        },
        watch(settings, emit, signal) {
            const { channel, fits } = wanted(settings), file = place(settings), me = {};
            watched.set(file, me);
            async function follow() {
                // The first time only what comes from now on counts.
                const earlier = load(file), known = earlier?.at;
                let at = known ?? (Date.now() / 1000).toFixed(6), failures = 0, isKnown = false;
                // The newest message that was left out because it was too old. A file of an earlier version does not name it.
                let late = earlier?.late ?? [at, (Date.now() / 1000 - hour).toFixed(6)].sort()[0];
                save(file, at, late);
                // CCC may have ended before it stored what was reported last. It knows the messages it has, so telling them again is safe.
                let from = known === undefined ? at : (Number(known) - again).toFixed(6);
                while (!signal.aborted) {
                    let rest = 10;
                    try {
                        const bot = await whoami(signal);
                        const { found } = await all(context.settings, "conversations.history", { channel, oldest: from }, "messages", { signal, pages: 10 });
                        const old = (Date.now() / 1000 - hour).toFixed(6);
                        let newest = at, left = late, count = 0;
                        for (const m of found.filter(m => m.ts > from).sort((a, b) => a.ts < b.ts ? -1 : 1)) {
                            if (signal.aborted) return;
                            const event = fits(bot, m);
                            // What was reported before is told again however old it is by now.
                            if (event && (m.ts >= old || m.ts <= at && m.ts > late)) emit(event);
                            else if (event && m.ts > late) { count++; left = m.ts; }
                            if (m.ts > newest) newest = m.ts;
                        }
                        save(file, newest, left);
                        from = at = newest;
                        late = left;
                        if (count) await told("late:" + file, "completed", "Slack에 1시간 넘게 지난 글 " + count + "개가 있습니다", "CCC가 쉬는 동안 온 글이라 자동으로 시작하지 않았습니다: " + linkTo(bot.url, channel, at));
                        failures = 0;
                        isKnown = false;
                    } catch (error) {
                        if (signal.aborted) return;
                        failures++;
                        rest = error.seconds ?? Math.min(300, 10 * 2 ** failures);
                        // A short break passes by itself. Being refused does not.
                        if (!isKnown && (failures >= 6 || !["unreachable", "limited"].includes(error.code))) {
                            isKnown = true;
                            await told("read:" + channel, "failed", "Slack 채널을 읽지 못하고 있습니다", error.message);
                        }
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
