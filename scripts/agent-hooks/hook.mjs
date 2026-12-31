// What Claude Code and Codex run at their events, so that CCC knows what the session does: node hook.mjs <what>
// One file without other modules, because it also runs in containers. It never disturbs the CLI: whatever fails, it says nothing and ends well.
// Neither message contents nor the key are arguments or shell input.
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { Agent, request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

const isWindows = process.platform === "win32";
// The programs below are looked for in PATH only (packages/device-lab/src/program-search.ts).
if (isWindows) process.env.NoDefaultCurrentDirectoryInExePath ??= "ccc";
const {CCC_AGENT_URL:url,CCC_AGENT_KEY:key} = process.env;
/** `isAway`: nobody answered, so a later attempt may work. `isRefused`: CCC answered with a refusal. */
const failure = kind => Object.assign(new Error(),{[kind]:true});
/** With an agent of its own, no proxy of the environment gets to see it. This side closes the connection once it has the answer: if CCC did, Windows would
 *  often lose the answer (src/closing-agent.ts). */
const connections = new Agent({keepAlive:true});
connections.keepSocketAlive = () => false;
const ask = (path,data,seconds = 2) => new Promise((done,fail) => {
    const away = () => { fail(failure("isAway")); };
    const sent = request(url + path,{method:"POST",agent:connections,headers:{Authorization:"Bearer " + key},signal:AbortSignal.timeout(seconds * 1000)},answer => {
        const parts = [];
        answer.on("data",part => { parts.push(part); }).on("error",away).on("end",() => {
            if (answer.statusCode >= 300) return fail(failure("isRefused"));
            try { done(JSON.parse(Buffer.concat(parts).toString())); } catch (error) { fail(error); }
        });
    });
    sent.on("error",away).end(JSON.stringify(data));
});
async function input() {
    const parts = [];
    for await (const part of process.stdin) parts.push(part);
    return Buffer.concat(parts);
}
const event = async () => JSON.parse((await input()).toString());
function needed(from, name) {
    if (from[name] === undefined) throw new Error("missing");
    return from[name];
}
/** Ends once the CLI has it. */
const say = answer => new Promise((done,fail) => { process.stdout.write(JSON.stringify(answer) + "\n",error => { if (error) fail(error); else done(); }); });
/** Tells a use of a tool from others. Claude adds the answers to what it asks itself. */
const useOf = e => createHash("sha256").update(JSON.stringify([e.tool_name,e.agent_id ?? "",["AskUserQuestion","ExitPlanMode"].includes(e.tool_name) ? "" : e.tool_input ?? ""])).digest("hex");
const caller = process.ppid;
let looked = Date.now();
/** Nobody waits for the answer any more. */
async function isLeft() {
    if (!isWindows) return process.ppid === 1 || process.ppid !== caller;
    try { process.kill(caller,0); } catch (error) { if (error.code === "ESRCH") return true; }
    // Another process can have the number by now. It began after this one. Asking for that takes a program, so only once a minute.
    if (Date.now() - looked < 60_000) return false;
    looked = Date.now();
    // Only the modules of the system: PowerShell otherwise first reads all that are installed, which can take half a minute.
    const later = `$env:PSModulePath = [Environment]::SystemDirectory + '\\WindowsPowerShell\\v1.0\\Modules'; if ((Get-Process -Id ${caller}).StartTime -gt (Get-Process -Id ${process.pid}).StartTime) { 'later' }`;
    return new Promise(done => {
        execFile("powershell",["-NoProfile","-NonInteractive","-Command",later],{timeout:20_000,windowsHide:true},(error,out) => { done(!error && out.trim() === "later"); });
    });
}
/** The shell in which the CLI itself would have run the command of the user. Git Bash sets MSYSTEM for its programs. */
const shell = !isWindows ? ["/bin/sh","-c"] : process.env.MSYSTEM ? ["bash","-c"] : ["powershell","-NoProfile","-Command"];
/** The first characters. Never half of one. */
const start = (text,length) => Array.from(text.slice(0,length * 2)).slice(0,length).join("").toWellFormed();

const all = {
    /** A message counts as received once it was printed for the CLI. Otherwise the next prompt brings it again. */
    async inbox() {
        const {context,ids} = await ask("/inbox",{confirm:true});
        if (!context) return;
        await say({hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:context}});
        if (ids.length) await ask("/received",{ids});
    },
    /** Claude announces its helpers itself. Their task and output are not read. */
    async subagent() {
        const e = await event();
        await ask("/subagent",{event:needed(e,"hook_event_name"),id:needed(e,"agent_id"),type:e.agent_type || ""});
    },
    /** Says which conversation the CLI shows. Both CLIs document `session_id` on the standard input of this event. */
    async conversation() { await ask("/conversation",{id:needed(await event(),"session_id")}); },
    /** Says what the agent does: the name of the event and the type of a notification. Of a prompt it sends a hash, which tells CCC its own prompts
     *  from those of the user, and the first line, once and only if CCC answers that the session has no name yet. It prints nothing, so it decides nothing. */
    async activity() {
        const e = await event(), seen = {event:needed(e,"hook_event_name"),type:start(String(e.notification_type || ""),200)};
        if (seen.event === "UserPromptSubmit" && typeof e.prompt === "string") seen.prompt = createHash("sha256").update(e.prompt).digest("hex");
        // The end of the tool that asked the user shows the answer, that of another one beside it does not. Its input is only hashed.
        if (typeof e.tool_name === "string") seen.tool = {key:useOf(e),...(e.agent_id ? {agent:start(String(e.agent_id),128)} : {}),...(e.duration_ms >= 0 ? {took:e.duration_ms} : {})};
        if (!(await ask("/activity",seen)).name) return;
        const line = e.prompt.split(/[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/).map(l => l.trim()).find(Boolean);
        if (line) await ask("/name",{line:start(line,200)});
    },
    /** Claude tells a status line, and nothing else, what is left of its account. This one passes only that on. Then it shows the status line that
     *  the user has set up, which the one of CCC takes the place of: the same settings files in the same order as in the documentation. */
    async status() {
        const raw = await input();
        let told;
        try { told = JSON.parse(raw.toString()); } catch { /* The user's own status line may understand it. */ }
        const limits = told?.rate_limits ?? {}, left = Object.fromEntries(["five_hour","seven_day"].filter(name => limits[name]).map(name => [name,limits[name]]));
        const report = Object.keys(left).length ? ask("/limits",left).catch(() => undefined) : undefined;
        const root = told?.workspace?.project_dir ?? process.cwd(), home = process.env.CLAUDE_CONFIG_DIR || join(homedir(),".claude");
        for (const file of [join(root,".claude/settings.local.json"),join(root,".claude/settings.json"),join(home,"settings.json")]) {
            let line;
            try { line = JSON.parse(readFileSync(file,"utf8")).statusLine; } catch { continue; }
            if (!line) continue;
            if (line.command) await new Promise(done => {
                const own = spawn(shell[0],[...shell.slice(1),line.command],{stdio:["pipe","inherit","inherit"],windowsHide:true});
                own.on("error",done).on("close",done);
                // It need not read all of it.
                own.stdin.on("error",() => undefined).end(raw);
            });
            break;
        }
        await report;
    },
    /** Codex tells its own app server, and nothing else, what is left of its account. This asks the installed program after an answer, as its
     *  documentation describes, and only when CCC wants to know. CCC itself never sees the login. */
    async limits() {
        if (!(await ask("/limits",{})).wanted) return;
        const codex = spawn("codex",["app-server"],{stdio:["pipe","pipe","ignore"],
            // npm installs a command file there, which only a shell starts.
            shell:isWindows,windowsHide:true}), waiting = new Map();
        const over = new Promise(done => { codex.on("error",done).on("close",done); }).then(() => ({}));
        const timer = setTimeout(() => codex.kill("SIGKILL"),20_000);
        codex.stdin.on("error",() => undefined);
        createInterface({input:codex.stdout}).on("line",line => {
            let answer;
            try { answer = JSON.parse(line); } catch { return void codex.kill("SIGKILL"); }
            if (!("method" in answer)) waiting.get(answer.id)?.(answer.result ?? {});
        });
        const tell = message => { codex.stdin.write(JSON.stringify(message) + "\n"); };
        const call = (id,method,params) => Promise.race([over,new Promise(done => { waiting.set(id,done); tell({id,method,params}); })]);
        try {
            await call(1,"initialize",{clientInfo:{name:"ccc",title:"CCC",version:"1.0.0"}});
            tell({method:"initialized"});
            const {account} = await call(2,"account/read",{refreshToken:false}), {rateLimits} = await call(3,"account/rateLimits/read",null);
            const windows = [rateLimits?.primary,rateLimits?.secondary].filter(Boolean).map(w =>
                Object.fromEntries(["usedPercent","windowDurationMins","resetsAt"].filter(name => w[name] != null).map(name => [name,w[name]])));
            await ask("/limits",{windows,...(account?.email ? {email:account.email} : {})});
        } finally {
            clearTimeout(timer);
            codex.kill("SIGKILL");
        }
    },
    /** Antigravity runs its status line in interactive sessions. This asks `agy usage --json` when CCC wants to know,
     *  and runs any status line the user configured in `.gemini/antigravity-cli/settings.json`. CCC itself never sees the login. */
    async "agy-status"() {
        const raw = await input();
        let told;
        try { told = JSON.parse(raw.toString()); } catch { /* The user's own status line may understand it. */ }
        const report = (async () => {
            if (!url || !key) return;
            if (!(await ask("/limits",{})).wanted) return;
            const bin = process.env.CCC_AGY_BIN;
            const agy = bin
                ? spawn(bin,["usage","--json"],{stdio:["ignore","pipe","ignore"],windowsHide:true})
                : spawn("agy",["usage","--json"],{stdio:["ignore","pipe","ignore"],shell:isWindows,windowsHide:true});
            const chunks = [];
            let size = 0, overflow = false;
            const limit = 256 * 1024;
            const timer = setTimeout(() => agy.kill("SIGKILL"),20_000);
            try {
                const code = await new Promise(done => {
                    agy.stdout.on("data",part => {
                        size += part.length;
                        if (size > limit) { overflow = true; agy.kill("SIGKILL"); return; }
                        chunks.push(part);
                    });
                    agy.on("error",() => done(-1)).on("close",c => done(c ?? -1));
                });
                if (overflow || code !== 0) return;
                const text = Buffer.concat(chunks).toString("utf8").trim();
                let parsed;
                try { parsed = JSON.parse(text); } catch {
                    for (const line of text.split(/\r?\n/).reverse()) {
                        const trimmed = line.trim();
                        if (!trimmed.startsWith("{")) continue;
                        try { parsed = JSON.parse(trimmed); break; } catch { /* continue */ }
                    }
                }
                if (parsed?.status !== "SUCCESS" || !Array.isArray(parsed?.command?.data?.groups)) return;
                const groups = [];
                for (const g of parsed.command.data.groups.slice(0,10)) {
                    if (!g || typeof g.name !== "string" || !g.name.trim() || !Array.isArray(g.buckets)) continue;
                    const buckets = [];
                    for (const b of g.buckets.slice(0,10)) {
                        if (!b || typeof b.remaining_fraction !== "number" || !Number.isFinite(b.remaining_fraction)) continue;
                        const fraction = Math.min(1,Math.max(0,b.remaining_fraction));
                        buckets.push({
                            ...(typeof b.id === "string" && b.id ? {id:start(b.id,100)} : {}),
                            ...(typeof b.name === "string" && b.name ? {name:start(b.name,100)} : {}),
                            ...(typeof b.window === "string" && b.window ? {window:start(b.window,40)} : {}),
                            remaining_fraction:fraction,
                            ...(typeof b.reset_time === "string" && b.reset_time ? {reset_time:start(b.reset_time,64)} : {}),
                        });
                    }
                    if (buckets.length) groups.push({name:start(g.name.trim(),100),buckets});
                }
                if (groups.length) await ask("/limits",{groups});
            } finally {
                clearTimeout(timer);
                agy.kill("SIGKILL");
            }
        })().catch(() => undefined);
        const root = [told?.workspace?.project_dir,told?.workspace?.current_dir,told?.cwd].find(v => typeof v === "string" && v.trim()) ?? process.cwd();
        const files = [...new Set([join(root,".gemini/antigravity-cli/settings.json"),join(homedir(),".gemini/antigravity-cli/settings.json")])];
        for (const file of files) {
            let line;
            try { line = JSON.parse(readFileSync(file,"utf8")).statusLine; } catch { continue; }
            if (!line || line.enabled === false) continue;
            if (typeof line.command === "string" && line.command.trim()) await new Promise(done => {
                const own = isWindows
                    ? spawn(process.env.ComSpec || "cmd.exe",["/d","/s","/c",`"${line.command}"`],{stdio:["pipe","inherit","inherit"],windowsHide:true,windowsVerbatimArguments:true})
                    : spawn("/bin/sh",["-c",line.command],{stdio:["pipe","inherit","inherit"],windowsHide:true});
                own.on("error",done).on("close",done);
                own.stdin.on("error",() => undefined).end(raw);
            });
            break;
        }
        await report;
    },
    /** Asks CCC whether the agent of a task may stop. Both CLIs document this answer, which sends the agent back to work with the reason.
     *  While a question to the user is open it waits for the answer, also through a restart of the server, and hands it over as that reason.
     *  Claude also says what still runs in the background and may wake it. */
    async stopping() {
        const e = await event(), some = list => Boolean(list && Object.keys(list).length), busy = some(e.background_tasks) || some(e.session_crons);
        const isLater = error => { if (!error.isAway && !error.isRefused) throw error; };
        let answer;
        for (let i = 0; i < 20 && !answer; i++) {
            try { answer = await ask("/stopping",{busy},5); } catch (error) { isLater(error); await pause(1000); }
        }
        while (answer?.wait) {
            await pause(1000);
            if (await isLeft()) return;
            try { answer = await ask("/stopping",{waiting:answer.wait},5); } catch (error) { isLater(error); }
        }
        if (!answer?.reason) return;
        await say({decision:"block",reason:answer.reason});
        if (answer.ids?.length) await ask("/received",{ids:answer.ids},5);
    },
    /** Tells CCC what Claude asks the user before it uses a tool, while the terminal shows the same question. As documented, whoever decides first
     *  counts. Without an answer it prints nothing, and the question stays in the terminal. Of long arguments CCC gets the beginning. */
    async asking() {
        const e = await event(), tool = needed(e,"tool_name"), given = e.tool_input ?? {}, data = {id:randomUUID(),tool,key:useOf(e),about:{},...(e.agent_id ? {agent:start(String(e.agent_id),128)} : {})};
        if (tool === "AskUserQuestion") {
            data.choices = given.questions.map(q => ({question:q.question,header:q.header || "",many:Boolean(q.multiSelect),
                options:q.options.map(o => ({label:o.label,description:o.description || ""}))}));
        } else {
            let left = 12_000;
            for (const [name,value] of Object.entries(given)) {
                const whole = typeof value === "string" ? value : JSON.stringify(value), text = start(whole,Math.min(6000,left)), key = start(name,100);
                // The user decides about what the card shows, so it has to say that this is not all.
                if (text !== whole || key !== name) data.cut = true;
                if (left <= 0) break;
                data.about[key] = text;
                left -= text.length;
            }
        }
        // Claude writes the step into the conversation at about the same time. Without it the page shows the question, but cannot tell when it was
        // answered in the terminal. So this looks again before every attempt.
        const find = () => { try { data.use ??= step(e); } catch { /* No conversation to read yet. */ } };
        find();
        for (let i = 0; i < 10 && !data.use; i++) { await pause(100); find(); }
        let decision;
        while (!decision) {
            if (await isLeft()) return;
            find();
            let answer;
            try { answer = await ask("/asking",data,30); }
            catch (error) {
                if (!error.isAway) return;
                await pause(1000);
                continue;
            }
            if (answer.over) return;
            decision = answer.decision;
        }
        const {allow,answers} = decision, asks = ["AskUserQuestion","ExitPlanMode"].includes(tool);
        await say({hookSpecificOutput:{hookEventName:"PermissionRequest",decision:!allow ? {behavior:"deny",message:"The user declined this in CCC."}
            : {behavior:"allow",...(asks ? {updatedInput:{...given,...(answers && Object.keys(answers).length ? {answers} : {})}} : {})}}});
    },
};
/** The step of the conversation that asks, from the end of its file. The same command can have run before, so a step that has its result is another one. */
function step({transcript_path:path,tool_name:tool,tool_input:given}) {
    const file = openSync(path,"r");
    let lines;
    try {
        const {size} = fstatSync(file), from = Math.max(0,size - 4_000_000), part = Buffer.alloc(size - from);
        lines = part.toString("utf8",0,readSync(file,part,0,part.length,from)).split("\n");
    } finally { closeSync(file); }
    const over = new Set();
    for (const line of lines.reverse()) {
        let content;
        try { ({message:{content}} = JSON.parse(line)); } catch { continue; }
        if (!Array.isArray(content)) continue;
        for (const p of content) if (p.type === "tool_result") over.add(p.tool_use_id);
        const found = content.find(p => p.type === "tool_use" && p.name === tool && !over.has(p.id) && isDeepStrictEqual(p.input,given));
        if (found) return found.id;
    }
}

// The CLI may have ended. Then nobody reads what this says.
process.stdout.on("error",() => undefined);
try { await all[process.argv[2]](); } catch { /* CCC is away, or the event is of another kind. The CLI goes on as without CCC. */ }
process.exit(0);
