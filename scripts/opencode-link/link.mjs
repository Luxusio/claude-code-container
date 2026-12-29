// A plugin of OpenCode, so that CCC can add messages to the conversation that OpenCode shows, stop a turn and answer what it asks.
// OpenCode offers all of this itself: its documentation describes the events, the hook of a prompt and what a plugin can call.
// `server` is for OpenCode 1 and `setup` for OpenCode 2. Each loads only its own.
// To the CCC server this speaks like scripts/codex-link. One file without other modules of ours, because it also runs in containers.
// CCC names it in OPENCODE_CONFIG_CONTENT, for one session only. Whatever fails here, OpenCode goes on as without CCC.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";

const {CCC_AGENT_URL:url,CCC_AGENT_KEY:key,CCC_OPENCODE_LINK_LOG:log} = process.env, own = Symbol.for("ccc-link"), began = Symbol.for("ccc-link-began");
const pause = ms => new Promise(done => setTimeout(done,ms)), digest = text => createHash("sha256").update(text).digest("hex");
const note = value => { if (log) try { appendFileSync(log,JSON.stringify(value).slice(0,600) + "\n"); } catch { /* It is only for looking for a fault. */ } };
/** The first characters. Never half of one. */
const start = (text,length) => Array.from(text.slice(0,length * 2)).slice(0,length).join("").toWellFormed();
const ask = async (path,data,signal = AbortSignal.timeout(30_000)) => {
    const response = await fetch(url + path,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify(data),signal});
    if (!response.ok) throw Object.assign(new Error("refused"),{refused:true});
    return response.json();
};
/** Facts of CCC that nothing waits for. In their order, or the end of a turn could arrive before its beginning. */
let telling = Promise.resolve();
const tell = (path,data) => { note({tell:path,data}); return telling = telling.then(() => ask(path,data,AbortSignal.timeout(5000))).catch(() => undefined); };
const activity = (event,more = {}) => tell("/activity",{event,type:"",...more});
/** The same names that Claude has for its tools, which the page of CCC knows. */
const names = {bash:"Bash",shell:"Bash",edit:"Edit",write:"Write",read:"Read",glob:"Glob",grep:"Grep",list:"LS",webfetch:"WebFetch",websearch:"WebSearch",task:"Task",subagent:"Task",skill:"Skill",external_directory:"폴더 밖의 파일"};

/** What both versions share: what CCC wants, what the agent does, and what it asks. `parentOf`: of a conversation of a helper. `say`, `stop`: in a conversation.
 *  `begin`: a new conversation, if OpenCode shows an empty page. `first`: what it is told as soon as it can listen. */
function link({parentOf,say,stop,begin,first}) {
    const over = new AbortController();
    /** The conversation of the terminal. */
    let shown, busy = false, wake = () => undefined, isStarting = false;
    /** Why a turn ended, by conversation. */
    const ends = new Map(), helpers = new Set();
    const setBusy = now => { if (busy !== now) { busy = now; wake(); } };
    function show(id) {
        if (shown === id) return;
        shown = id;
        tell("/conversation",{id});
    }
    /** Was to be stopped before it had begun to work. OpenCode only stops what works, so it is stopped then. */
    let early;
    /** Questions that are open, by their number at OpenCode. */
    const open = new Map();
    /** The terminal asks too. Whoever answers first decides, and OpenCode tells the other one. */
    async function decide(id, session, data, answer) {
        const helper = await parentOf(session).catch(() => undefined) ? {agent:session} : {}, gone = new AbortController(), use = digest(id);
        open.set(id,{gone,key:use,agent:helper});
        activity("PermissionRequest",{tool:{key:use,...helper}});
        await telling;
        const question = {id:randomUUID(),key:use,...helper,...data};
        while (!gone.signal.aborted && !over.signal.aborted) {
            let reply;
            try { reply = await ask("/asking",question,AbortSignal.any([gone.signal,over.signal,AbortSignal.timeout(30_000)])); }
            catch (error) { if (error.refused || gone.signal.aborted) return; await pause(1000); continue; }
            if (reply.over) return;
            if (!reply.decision) continue;
            await answer(reply.decision).catch(error => { note({answered:id,failed:String(error)}); });
            return;
        }
    }
    return {
        show,decide,
        get shown() { return shown; },
        /** Before OpenCode hands a prompt to the model, whoever wrote it. Resolves with what CCC adds for the model. */
        async begins(id, words, agent) {
            if (await parentOf(id)) {
                if (!helpers.has(id)) { helpers.add(id); tell("/subagent",{event:"SubagentStart",id,type:start(agent ?? "",60)}); }
                return undefined;
            }
            // It has said so only once the model is asked, and until then CCC would send the next words.
            isStarting = true;
            ends.delete(id);
            setBusy(true);
            show(id);
            activity("UserPromptSubmit",{prompt:digest(words)}).then(reply => {
                const line = reply?.name && words.split(/[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/).map(l => l.trim()).find(Boolean);
                if (line) tell("/name",{line:start(line,200)});
            });
            const {context,ids} = await ask("/inbox",{confirm:true},AbortSignal.timeout(5000));
            return context ? {text:context,taken() { if (ids.length) tell("/received",{ids}); }} : undefined;
        },
        works(id) {
            if (id !== shown) return;
            isStarting = false;
            setBusy(true);
            if (early === id) { early = undefined; ends.set(id,"Interrupt"); void stop(id).catch(() => undefined); }
        },
        /** `why`: it was no ordinary end. A turn that could not even begin says nothing else. */
        fails(id, why) {
            ends.set(id,why);
            if (early === id) early = undefined;
            if (id === shown && isStarting) { isStarting = false; ends.delete(id); activity(why); setBusy(false); }
        },
        rests(id) {
            if (helpers.delete(id)) tell("/subagent",{event:"SubagentStop",id,type:""});
            if (id !== shown || !busy) return;
            activity(ends.get(id) ?? "Stop");
            ends.delete(id);
            isStarting = false;
            setBusy(false);
        },
        settle(id, isAllowed) {
            const one = open.get(id);
            if (!one) return;
            open.delete(id);
            one.gone.abort();
            activity(isAllowed ? "PostToolUse" : "PostToolUseFailure",{tool:{key:one.key,...one.agent}});
        },
        isGone(id) { if (id === shown) { shown = undefined; setBusy(false); } },
        async listen() {
            if (first && shown) {
                isStarting = true;
                setBusy(true);
                await say(shown,first).catch(error => { note({first:String(error)}); isStarting = false; activity("StopFailure"); setBusy(false); });
            }
            while (!over.signal.aborted) {
                const again = new AbortController(), was = busy;
                wake = () => { if (busy !== was) again.abort(); };
                const order = await ask("/link/next",{busy},AbortSignal.any([again.signal,over.signal,AbortSignal.timeout(30_000)])).catch(async error => {
                    if (!again.signal.aborted) await pause(error.refused ? 5000 : 500);
                    return {op:"none"};
                });
                if (order.op !== "none") note({order:order.op,shown});
                if (order.op === "stop" && shown) {
                    const id = shown;
                    if (isStarting) early = id;
                    ends.set(id,"Interrupt");
                    await stop(id).catch(() => undefined);
                }
                if (order.op !== "prompt") continue;
                isStarting = busy = true;
                early = undefined;
                const id = shown ?? await begin().catch(() => undefined);
                if (!id) { isStarting = false; setBusy(false); await ask("/link/refused",{ids:order.ids}).catch(() => undefined); continue; }
                ends.delete(id);
                /** `unsure`: nobody can tell whether it arrived. */
                const failed = await say(id,order.text).then(() => undefined,error => { note({say:String(error)}); return {unsure:error.refused !== true}; });
                if (failed) { isStarting = false; setBusy(false); }
                await ask(failed ? "/link/refused" : "/link/entered",{ids:order.ids,...(failed?.unsure ? {unsure:true} : {})}).catch(() => undefined);
            }
        },
        end() { over.abort(); for (const {gone} of open.values()) gone.abort(); },
        signal:over.signal,
    };
}
/** What a card shows about the use of a tool. */
function useOf(tool, patterns, {filepath,diff,...others}) {
    const data = {tool:names[tool] ?? tool.replace(/^ccc_agent_/,"mcp__ccc_agent__"),about:{}};
    let left = 12_000;
    const all = {...(filepath === undefined ? {} : {file_path:filepath}),...(diff === undefined ? {} : {changes:diff}),...others};
    // What the tool itself says is the same, only in more words.
    if (!Object.keys(all).length) all.patterns = patterns.join("\n");
    for (const [name,value] of Object.entries(all)) {
        if (value === undefined || name === "files") continue;
        const whole = typeof value === "string" ? value : JSON.stringify(value), text = start(whole,Math.min(6000,left)), label = start(name,100);
        // The user decides about what the card shows, so it has to say that this is not all.
        if (text !== whole || label !== name) data.cut = true;
        if (left <= 0) break;
        data.about[label] = text;
        left -= text.length;
    }
    return data;
}
const isOff = () => !url || !key || globalThis[own];
/** Another OpenCode that the agent starts is not this session. */
const outside = given => given ? Buffer.from(given,"base64").toString() : "";

/** `conversation`: the one that OpenCode was started with. `own`: what the user had in OPENCODE_CONFIG_CONTENT, in Base64. */
async function server({client}, {conversation,own:given} = {}) {
    // OpenCode starts its plugins for every folder that it works in. The first one is that of the terminal.
    if (isOff()) return {};
    globalThis[own] = true;
    /** How the next turn begins if CCC writes: like the last one of the user there. */
    let manner = {};
    const parents = new Map(), post = (path,body) => client._client.post({url:path,body,headers:{"Content-Type":"application/json"}});
    const done = async answer => { const {error} = await answer; if (error) throw Object.assign(new Error(JSON.stringify(error)),{refused:true}); };
    const here = link({
        async parentOf(id) {
            if (!parents.has(id)) parents.set(id,(await client.session.get({path:{id}})).data?.parentID);
            return parents.get(id);
        },
        say:(id,text) => done(client.session.promptAsync({path:{id},body:{...manner,parts:[{type:"text",text}]}})),
        stop:id => done(client.session.abort({path:{id}})),
        /** Before the first words OpenCode has no conversation and shows an empty page. */
        async begin() {
            const {data} = await client.session.create({body:{}});
            await post("/tui/select-session",{sessionID:data.id});
            return data.id;
        },
    });
    /** A session that goes on begins like its last turn: another agent could be allowed more than the one that the user chose. */
    async function mannerOf(id) {
        const {data = []} = await client.session.messages({path:{id},query:{limit:50}});
        const last = data.map(m => m.info).findLast(m => m.role === "user");
        return last ? {agent:last.agent,model:last.model && {providerID:last.model.providerID,modelID:last.model.modelID},variant:last.model?.variant ?? last.variant} : {};
    }
    const told = {
        "session.created":({info}) => { parents.set(info.id,info.parentID); },
        "session.deleted":({info}) => { here.isGone(info.id); },
        "session.error":({sessionID,error}) => { if (sessionID !== undefined) here.fails(sessionID,error?.name === "MessageAbortedError" ? "Interrupt" : "StopFailure"); },
        "session.status":({sessionID,status}) => { if (status.type === "idle") here.rests(sessionID); else here.works(sessionID); },
        "permission.asked":({id,sessionID,permission,patterns = [],metadata = {}}) => { void here.decide(id,sessionID,useOf(permission,patterns,metadata),
            ({allow}) => done(client.postSessionIdPermissionsPermissionId({path:{id:sessionID,permissionID:id},body:{response:allow ? "once" : "reject"}}))); },
        "permission.replied":({requestID,permissionID,reply,response}) => { here.settle(requestID ?? permissionID,(reply ?? response) !== "reject"); },
        "question.asked":({id,sessionID,questions}) => { void here.decide(id,sessionID,{tool:"AskUserQuestion",about:{},
            choices:questions.map(q => ({question:q.question,header:q.header || "",many:q.multiple === true,options:(q.options ?? []).map(o => ({label:o.label,description:o.description || ""}))}))},
        ({allow,answers = {}}) => done(allow ? post("/question/" + id + "/reply",{answers:questions.map(q => answers[q.question] ? [answers[q.question]] : [])}) : post("/question/" + id + "/reject",{}))); },
        "question.replied":({requestID}) => { here.settle(requestID,true); },
        "question.rejected":({requestID}) => { here.settle(requestID,false); },
    };
    // OpenCode answers its plugins only once all of them have started.
    setTimeout(() => { void (async () => {
        if (conversation) { manner = await mannerOf(conversation).catch(() => ({})); here.show(conversation); }
        await here.listen();
    })().catch(error => { note({failed:String(error)}); }); },0);
    return {
        event:async ({event:{type,properties}}) => { try { told[type]?.(properties); } catch (error) { note({type,failed:String(error)}); } },
        "chat.message":async ({sessionID,agent}, {message,parts}) => { try {
            const more = here.begins(sessionID,parts.find(p => p.type === "text" && !p.synthetic)?.text ?? "",agent ?? message.agent);
            if (!parents.get(sessionID)) {
                const {providerID,modelID,variant} = message.model ?? {};
                manner = {agent:message.agent,...(modelID ? {model:{providerID,modelID}} : {}),...(variant ?? message.variant ? {variant:variant ?? message.variant} : {})};
            }
            const found = await more;
            if (!found) return;
            parts.push({id:"prt_" + Date.now().toString(16) + randomUUID().replaceAll("-",""),sessionID,messageID:message.id,type:"text",text:found.text,synthetic:true});
            found.taken();
        } catch (error) { note({chat:String(error)}); } },
        "shell.env":async (_input, {env}) => { env.OPENCODE_CONFIG_CONTENT = outside(given); },
        dispose:async () => { here.end(); globalThis[own] = undefined; },
    };
}

/** OpenCode 2. CCC starts it with a server of its own and gives it the number of its conversation, also of a new one. */
async function setup(ctx) {
    if (isOff()) return;
    globalThis[own] = true;
    const {conversation,own:given,first} = ctx.options, parents = new Map(), waiting = new Map();
    const here = link({
        async parentOf(id) {
            if (!parents.has(id)) parents.set(id,(await ctx.session.get({sessionID:id})).parentID);
            return parents.get(id);
        },
        async say(id, text) {
            // The terminal only makes it with the first words that are typed there.
            try { await ctx.session.get({sessionID:id}); }
            catch { await ctx.session.create({id,location:{directory:ctx.location.directory}}); }
            await ctx.session.prompt({sessionID:id,text});
        },
        stop:id => ctx.session.interrupt({sessionID:id}),
        begin:async () => (await ctx.session.create({location:{directory:ctx.location.directory}})).id,
        /** OpenCode starts its plugins again when the settings change, but these words are for the beginning. */
        first:first && !globalThis[began] ? first.replaceAll("\u0001","{") : undefined,
    });
    globalThis[began] = true;
    const told = {
        "session.created":({sessionID,parentID,info}) => { parents.set(sessionID ?? info?.id,parentID ?? info?.parentID); },
        "session.deleted":({sessionID}) => { here.isGone(sessionID); },
        "session.execution.started":({sessionID}) => { here.works(sessionID); },
        "session.execution.succeeded":({sessionID}) => { here.rests(sessionID); },
        "session.execution.failed":({sessionID}) => { here.fails(sessionID,"StopFailure"); here.rests(sessionID); },
        "session.execution.interrupted":({sessionID}) => { here.fails(sessionID,"Interrupt"); here.rests(sessionID); },
        "permission.asked":({id,sessionID,action,resources = [],metadata = {}}) => { void here.decide(id,sessionID,useOf(action,resources,metadata),
            ({allow}) => ctx.permission.reply({sessionID,requestID:id,decision:allow ? "once" : "reject"})); },
        "permission.replied":({requestID,reply}) => { here.settle(requestID,reply !== "reject"); },
        /** A form can ask more than the page of CCC can show. Such a one is only for the terminal, and CCC says that it waits. */
        "form.created":({form:{id,sessionID,fields}}) => {
            if (!sessionID.startsWith("ses")) return;
            const isPlain = fields.every(f => (f.type === "string" || f.type === "multiselect") && f.options?.length && !f.when?.length);
            void here.decide(id,sessionID,{tool:"AskUserQuestion",about:{},...(isPlain ? {choices:fields.map(f => ({question:textOf(f),header:start(f.title || "",60),many:f.type === "multiselect",options:f.options.map(o => ({label:o.label,description:o.description || ""}))}))} : {about:{question:start(fields.map(textOf).join("\n"),6000)}})},
                ({allow,answers = {}}) => allow && isPlain ? ctx.session.form.reply({sessionID,formID:id,answer:Object.fromEntries(fields.flatMap(f => { const said = answers[textOf(f)]; return said ? [[f.key,valueOf(f,said)]] : []; }))}) : allow ? Promise.resolve() : ctx.session.form.cancel({sessionID,formID:id}));
        },
        "form.replied":({id}) => { here.settle(id,true); },
        "form.cancelled":({id}) => { here.settle(id,false); },
    };
    const textOf = f => f.description || f.title || f.key;
    const valueOf = (f,said) => { const one = label => f.options.find(o => o.label === label)?.value ?? label; return f.type === "multiselect" ? said.split(", ").map(one) : one(said); };
    await ctx.session.hook("prompt",async ({sessionID,prompt}) => { try {
        const more = await here.begins(sessionID,prompt.text);
        if (more) waiting.set(sessionID,more);
    } catch (error) { note({prompt:String(error)}); } });
    /** The model gets it as a message that the terminal does not show. */
    await ctx.session.hook("experimental.step",({sessionID,messages}) => {
        const more = waiting.get(sessionID);
        if (!more) return;
        waiting.delete(sessionID);
        messages.push({text:more.text});
        more.taken();
    });
    await ctx.shell.hook("create.before",({env}) => { env.OPENCODE_CONFIG_CONTENT = outside(given); });
    void (async () => {
        for await (const {type,data,properties} of ctx.event.subscribe({signal:here.signal})) try { told[type]?.(data ?? properties); } catch (error) { note({type,failed:String(error)}); }
    })().catch(error => { note({events:String(error)}); });
    if (conversation) here.show(conversation);
    void here.listen().catch(error => { note({failed:String(error)}); });
    return () => { here.end(); globalThis[own] = undefined; };
}
export default {id:"ccc-link",server,setup};
