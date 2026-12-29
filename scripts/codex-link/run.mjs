// Runs Codex in this terminal so that CCC can add messages to the same conversation, stop a turn and answer what Codex asks.
// Codex offers this itself: its app server holds the conversation, and its usual screen and this program are two clients of it.
// To the CCC server this speaks like scripts/claude-link. One file without other modules, because it also runs in containers.
//   node run.mjs codex <arguments as for codex>
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

// Programs are looked for in PATH only (packages/device-lab/src/program-search.ts).
if (process.platform === "win32") process.env.NoDefaultCurrentDirectoryInExePath ??= "ccc";
// With its own app server, Codex needs no other one in the background and refuses a word about it.
const [program,...given] = process.argv.slice(2), args = given.filter(arg => arg !== "--no-daemon"), {CCC_AGENT_URL:url,CCC_AGENT_KEY:key} = process.env;
const pause = ms => new Promise(done => setTimeout(done,ms)), text = (value,length = 6000) => (typeof value === "string" ? value : JSON.stringify(value)).slice(0,length);
/** CCC gives this to Codex in a container, which is the sandbox itself. A screen that goes on with a conversation of an app server may
 *  not say it (Codex 0.180), so the app server gets the same as settings. */
const free = "--dangerously-bypass-approvals-and-sandbox", goesOn = args.some((arg,i) => ["resume","fork"].includes(arg) && args[i - 1] !== "-c") && args.includes(free);
const settings = [...args.flatMap((arg,i) => arg === "-c" ? [arg,args[i + 1]] : []),...(goesOn ? ["-c",'approval_policy="never"',"-c",'sandbox_mode="danger-full-access"'] : [])];
const token = randomBytes(32).toString("base64url"), tokenName = "CCC_CODEX_LINK";
let screen, server;
/** What the app server said last. If it ends by itself, that is the reason. */
let lastWords = "";
// On Windows CCC names the script that npm installed. Windows does not start a script itself.
const start = (args,options) => /\.[cm]?js$/i.test(program) ? spawn(process.execPath,[program,...args],options) : spawn(program,args,options);

/** The app server says where it listens. It takes only clients that know the token, which no other program sees. */
function begin() {
    return new Promise((done,fail) => {
        server = start(["app-server",...settings,"--listen","ws://127.0.0.1:0","--ws-auth","capability-token","--ws-token-sha256",createHash("sha256").update(token).digest("hex")],
            {stdio:["ignore","pipe","pipe"]});
        let said = "";
        const timer = setTimeout(() => { fail(new Error("silent")); },15_000);
        const look = data => { if (said.length < 10_000) said += data; const found = /ws:\/\/127\.0\.0\.1:\d+/.exec(said)?.[0]; if (found) { clearTimeout(timer); done(found); } };
        server.stdout.on("data",look);
        server.stderr.on("data",look).on("data",data => { lastWords = (lastWords + data).slice(-2000); });
        server.once("error",fail);
        server.once("exit",() => { clearTimeout(timer); fail(new Error("ended")); });
    });
}
function show(more, plain = given) {
    screen = start([...more,...(more.length ? goesOn ? args.filter(arg => arg !== free) : args : plain)],{stdio:"inherit",env:{...process.env,...(more.length ? {[tokenName]:token} : {})}});
    screen.once("error",() => { finish(127); });
    const own = screen;
    screen.once("exit",(code,signal) => { if (own === screen) finish(code ?? (signal ? 130 : 1)); });
}
/** The Git repository around a folder. Its additional working copies belong to its main folder. */
function repository(folder) {
    for (let at = folder; ; at = dirname(at)) {
        const git = join(at,".git");
        if (existsSync(git)) {
            const main = statSync(git).isFile() && /^gitdir: (.*)[/\\]\.git[/\\]worktrees[/\\]/.exec(readFileSync(git,"utf8"))?.[1];
            return main && existsSync(resolve(at,main)) ? realpathSync(resolve(at,main)) : at;
        }
        if (at === dirname(at)) return undefined;
    }
}
/** Beside options, CCC passes a conversation to go on with, or a prompt, which is the last word then. */
function promptOf(all) {
    const words = all.flatMap((arg,i) => arg.startsWith("-") || all[i - 1] === "-c" ? [] : [i]);
    return words.length > (["resume","fork"].includes(all[words[0]]) ? 2 : 0) ? words.at(-1) : -1;
}
/** Codex names the folder in small letters on Windows, where the case makes no difference. */
const folderName = path => process.platform === "win32" ? path.toLowerCase() : path;
const isTrusted = (projects,folder) => Object.entries(projects ?? {}).some(([path,{trust_level:level} = {}]) => level && folderName(path) === folderName(folder));
/** Codex does not ask whether the user trusts the folder when its app server holds the conversation, and would just begin.
 *  So Codex as always starts first and asks, without the prompt, or it would begin with that by itself and CCC could never
 *  wake it. After the answer this one takes over with the prompt, unless something was already said there. */
async function enter(call, linked) {
    // Codex keeps the answer for the folder or for its repository. It does not ask where there is neither a repository nor settings of the project.
    const here = realpathSync(process.cwd()), root = repository(here);
    let asksSandbox = false;
    async function isSettled() {
        const {config,layers} = await call("config/read",{cwd:here,includeLayers:true});
        return ([here,root].some(f => f && isTrusted(config.projects,f)) || !root && !layers.some(l => l.name.type === "project")) && !(asksSandbox && !config.windows?.sandbox);
    }
    if (await isSettled()) return linked();
    // On Windows Codex asks right after that how it should protect the computer, and never again. Without an answer it has no sandbox and asks before every change of a file.
    asksSandbox = process.platform === "win32" && (await call("windowsSandbox/readiness").catch(() => ({}))).status === "notConfigured";
    const from = Math.floor(Date.now() / 1000);
    const prompt = promptOf(given);
    show([],given.filter((_,i) => i !== prompt));
    while (!await isSettled()) await pause(300);
    const {data:[last]} = await call("thread/list",{cwd:here,limit:1,sortKey:"created_at"});
    if (last?.createdAt >= from) return;
    const asked = screen;
    screen = undefined;
    await new Promise(done => { asked.once("exit",done); asked.kill(); });
    linked();
}
function finish(code) { server?.kill(); process.exit(code); }
/** The conversation is gone with its app server, which comes back nowhere. The screen would wait for it for ever, and the session would seem to go on. */
function lost(code, signal) {
    screen.removeAllListeners("exit").once("exit",() => {
        const reason = lastWords.trim().replace(/\r?\n/g,"\r\n");
        process.stderr.write(`\r\n\x1b[JCodex가 갑자기 끝났습니다 (${signal ?? "종료 코드 " + code}). 메시지를 다시 보내거나 세션을 다시 열면 이어집니다.\r\n${reason && "Codex가 마지막에 남긴 말:\r\n" + reason + "\r\n"}`,() => { finish(1); });
    });
    screen.kill();
}
// The screen is in the same terminal and gets the keys itself. Only the end of the terminal concerns both.
process.on("SIGINT",() => undefined);
for (const signal of ["SIGTERM","SIGHUP"]) process.on(signal,() => { server?.off("exit",lost); screen?.kill(signal); server?.kill(); setTimeout(() => process.exit(1),2000).unref(); });

const ask = async (path,data,signal = AbortSignal.timeout(30_000)) => {
    const response = await fetch(url + path,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify(data),signal});
    if (!response.ok) throw Object.assign(new Error("refused"),{refused:true});
    return response.json();
};
/** The conversation that the screen shows, and the turn that runs in it. */
let thread, turn, busy = false, wake = () => undefined;
/** How often Codex said that a turn began or ended. An answer that was on its way meanwhile may be older than that. */
let turns = 0;
/** CCC begins a turn, and Codex has not answered yet. What Codex says has ended by then is the turn before: it reports that end twice, some moments apart. */
let starting = false;
/** The turn whose words the conversation has. Codex writes them down only after its hooks: a turn that is stopped before that leaves a conversation without them. */
let written;
/** Resolves when they are there, the turn is over, or a hook takes so long that the stop comes first. */
async function wordsOf(id) { for (const end = Date.now() + 5000; written !== id && turn === id && Date.now() < end;) await pause(50); }

async function connect(address, linked) {
    const socket = new WebSocket(address,{headers:{Authorization:"Bearer " + token}}), waiting = new Map(), open = new Map();
    let last = 0;
    const send = value => socket.send(JSON.stringify(value));
    const call = (method,params) => new Promise((done,fail) => { const id = ++last; waiting.set(id,{done,fail}); send({id,method,params}); });
    let subscribed;
    /** Subscribes to a conversation of the user. Those of helpers of the agent have a parent. Before its first prompt there is nothing to subscribe to. */
    async function follow(id) {
        if (thread === id) return;
        const {thread:found} = await call("thread/read",{threadId:id,includeTurns:false});
        if (found.parentThreadId || found.ephemeral) return;
        const earlier = thread, isSwitch = earlier !== undefined;
        thread = id;
        busy = found.status?.type === "active";
        turn = undefined;
        wake();
        // Codex says nothing when the screen goes back to a conversation that is still loaded. Without a client it unloads one after a while.
        if (subscribed === earlier && isSwitch) { subscribed = undefined; await call("thread/unsubscribe",{threadId:earlier}).catch(() => undefined); }
        if (isSwitch) await ask("/conversation",{id}).catch(() => undefined);
    }
    /** What the app server said last about each conversation. The screen opens one that is not loaded, or begins a turn in one that rests.
     *  Codex does not say which one the screen shows. One that goes on by itself, or comes to its end, is not a sign. */
    const states = new Map();
    let following = Promise.resolve(), target;
    const turnTo = id => {
        target = id;
        // A helper of the agent is no conversation of the user.
        following = following.then(() => follow(id)).catch(() => undefined).then(() => { if (target === id) target = thread; });
    };
    async function subscribe() {
        if (!thread || subscribed === thread) return;
        const id = thread, before = turns, answer = await call("thread/resume",{threadId:id}).catch(() => undefined);
        if (!answer) return;
        subscribed = id;
        const running = answer.thread.turns?.findLast(t => t.status === "inProgress");
        turn ??= running?.id;
        if (running?.items?.length) written = running.id;
        if (turns === before) busy = answer.thread.status?.type === "active";
    }
    /** Conversations whose last turn failed. Codex runs no hook then, and the session would seem to work for ever. */
    const failed = new Set();
    const fail = id => {
        if (failed.has(id)) return;
        failed.add(id);
        // The first prompt can fail before it is known here that the conversation is the one of the user.
        void following.then(() => id === thread && ask("/activity",{event:"StopFailure",type:""})).catch(() => undefined);
    };
    /** What the steps that change files want to change. Codex says it when a step begins, and not again when it asks. */
    const changing = new Map();
    const told = {
        "item/started":({threadId,turnId,item}) => { if (threadId === thread) written = turnId; if (item.type === "fileChange") changing.set(item.id,item.changes); },
        "item/fileChange/patchUpdated":({itemId,changes}) => { changing.set(itemId,changes); },
        "item/completed":({item}) => { changing.delete(item.id); },
        "thread/started":({thread:t}) => { states.set(t.id,t.status?.type ?? "idle"); turnTo(t.id); },
        "thread/status/changed":({threadId,status}) => {
            const before = states.get(threadId) ?? "notLoaded";
            states.set(threadId,status.type);
            if (status.type === "active") failed.delete(threadId);
            if (threadId !== target && status.type !== "notLoaded" && (before === "notLoaded" || before !== "active" && status.type === "active")) turnTo(threadId);
            // This is told to everybody, the end of the turn only to whoever had subscribed by then.
            if (status.type === "systemError") fail(threadId);
            if (threadId !== thread || starting && status.type !== "active") return;
            turns++;
            busy = status.type === "active";
            if (!busy) turn = undefined;
            wake();
        },
        "turn/started":({threadId,turn:t}) => { if (threadId === thread) { turns++; starting = false; busy = true; turn = t.id; } },
        "turn/completed":({threadId,turn:t}) => {
            if (t.status === "failed") fail(threadId);
            if (threadId === thread && !starting && (turn === undefined || turn === t.id)) { turns++; busy = false; turn = undefined; wake(); }
        },
        "serverRequest/resolved":({requestId}) => { open.get(requestId)?.abort(); },
    };
    /** These say nothing about what the user allows: which step asks, how a screen may draw it, and what else could be answered. */
    const quiet = new Set(["threadId","turnId","itemId","startedAtMs","approvalId","commandActions","proposedExecpolicyAmendment","proposedNetworkPolicyAmendments","availableDecisions"]);
    const changeText = ({path,kind,diff}) => (relative(process.cwd(),path) || path) + ({add:" (새 파일)",delete:" (삭제)"}[kind.type] ?? (kind.move_path ? " → " + relative(process.cwd(),kind.move_path) : "")) + "\n" + diff.trimEnd();
    /** What the screen asks too. Whoever answers first decides, and Codex tells the other one. */
    async function decide({id,method,params}) {
        const isInput = method === "item/tool/requestUserInput", data = {id:randomUUID(),about:{}};
        if (isInput) {
            // CCC shows what is typed, so a secret belongs into the terminal.
            if (params.questions.some(q => q.isSecret)) return;
            data.tool = "AskUserQuestion";
            data.choices = params.questions.map(q => ({question:q.question,header:q.header,options:(q.options ?? []).map(o => ({label:o.label,description:o.description}))}));
        } else {
            data.tool = method === "item/fileChange/requestApproval" ? "apply_patch" : "exec_command";
            const changes = data.tool === "apply_patch" ? changing.get(params.itemId) : undefined;
            const {reason,command,cwd,grantRoot,kind,environmentId,networkApprovalContext,additionalPermissions,...others} = params;
            for (const [name,value] of [["description",reason],["command",command],["changes",changes?.map(changeText).join("\n\n")],["kind",kind !== "command" && kind],["cwd",cwd !== process.cwd() && cwd],["folder",grantRoot],
                ["environment",environmentId !== "local" && environmentId],["network",networkApprovalContext],["permissions",additionalPermissions]]) if (value) {
                data.about[name] = text(value);
                if (data.about[name] !== text(value,Infinity)) data.cut = true;
            }
            // What a later Codex adds could be a permission too.
            if (Object.entries(others).some(([name,value]) => !quiet.has(name) && value !== null && value !== undefined && value !== false)) data.cut = true;
            // The step began before CCC followed the conversation. The screen of Codex shows what it wants to change.
            if (data.tool === "apply_patch" && !changes?.length) data.cut = true;
        }
        const gone = new AbortController();
        open.set(id,gone);
        // Only a turn that runs asks. CCC takes back all questions of a session that is idle.
        if (!busy) { turns++; busy = true; wake(); }
        while (!gone.signal.aborted) {
            let answer;
            try { answer = await ask("/asking",data,AbortSignal.any([gone.signal,AbortSignal.timeout(30_000)])); }
            catch (error) { if (error.refused || gone.signal.aborted) break; await pause(1000); continue; }
            if (answer.over) break;
            if (!answer.decision) continue;
            const {allow,answers = {}} = answer.decision;
            // Codex knows no refusal of a question, so an empty answer goes back.
            send({id,result:isInput ? {answers:Object.fromEntries(params.questions.map(q => [q.id,{answers:allow ? [answers[q.question]] : []}]))} : {decision:allow ? "accept" : "decline"}});
            break;
        }
        open.delete(id);
    }
    const asks = ["item/commandExecution/requestApproval","item/fileChange/requestApproval","item/tool/requestUserInput"];
    socket.onmessage = ({data}) => {
        const message = JSON.parse(data);
        if (process.env.CCC_CODEX_LINK_LOG) import("node:fs").then(fs => fs.appendFileSync(process.env.CCC_CODEX_LINK_LOG,text(message,400) + "\n"));
        if (message.method && message.id !== undefined) { if (asks.includes(message.method)) void decide(message); return; }
        if (message.method) return told[message.method]?.(message.params);
        const one = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) one?.fail(new Error(message.error.message)); else one?.done(message.result);
    };
    await new Promise((done,fail) => { socket.onopen = done; socket.onerror = () => { fail(new Error("closed")); }; });
    socket.onclose = () => { for (const {fail} of waiting.values()) fail(new Error("closed")); waiting.clear(); };
    await call("initialize",{clientInfo:{name:"ccc",title:"CCC",version:"1"},capabilities:{experimentalApi:true}});
    send({method:"initialized"});
    await enter(call,linked);
    while (socket.readyState === WebSocket.OPEN) {
        try {
            if (!thread) for (const id of (await call("thread/loaded/list",{})).data) { if (!states.has(id)) states.set(id,"idle"); await follow(id); }
            await following;
            target = thread;
            await subscribe();
            // CCC may only send once there is a conversation. Until then the screen asks the user something.
            if (!thread) { await pause(500); continue; }
            const again = new AbortController(), was = busy;
            wake = () => { if (busy !== was) again.abort(); };
            const order = await ask("/link/next",{busy},AbortSignal.any([again.signal,AbortSignal.timeout(30_000)])).catch(async error => {
                if (!again.signal.aborted) await pause(error.refused ? 5000 : 500);
                return {op:"none"};
            });
            if (order.op === "stop" && turn) {
                await wordsOf(turn);
                if (turn) await call("turn/interrupt",{threadId:thread,turnId:turn}).catch(() => undefined);
            }
            if (order.op !== "prompt") continue;
            await following;
            busy = starting = true;
            const {ids} = order;
            let unsure = false;
            const entered = await call("turn/start",{threadId:thread,input:[{type:"text",text:order.text,text_elements:[]}]}).then(({turn:t}) => { turn = t.id; return true; },error => { unsure = error.message === "closed"; return false; });
            starting = false;
            if (!entered) busy = false;
            await ask(entered ? "/link/entered" : "/link/refused",{ids,...(!entered && unsure ? {unsure} : {})}).catch(() => undefined);
        } catch { await pause(500); }
    }
}
try {
    if (!url || !key) throw new Error("no CCC");
    const address = await begin();
    await connect(address,() => { server.once("exit",lost); show(["--remote",address,"--remote-auth-token-env",tokenName]); });
} catch {
    // Codex as always, only without the conversation in CCC. A screen that is there already goes on.
    if (!screen) { server?.kill(); show([]); }
}
