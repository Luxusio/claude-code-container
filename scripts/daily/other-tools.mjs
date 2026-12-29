// What stands in for Antigravity and for the model behind OpenCode. Used by B17.
import { createServer } from "node:http";

/** Antigravity in a terminal, as far as its documentation describes it: it keeps its conversation in a file, asks before some work and tells its status line
 *  what it does. There is no model to put behind it, so the whole program is a stand-in. */
export const agy = `const {appendFileSync,mkdirSync} = require("node:fs"), {join} = require("node:path"), {spawn} = require("node:child_process"), args = process.argv.slice(2), at = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
if (args.includes("--version")) { console.log("1.1.5"); process.exit(0); }
const id = at("--conversation") ?? require("node:crypto").randomUUID(), home = join(require("node:os").homedir(),".gemini/antigravity-cli"), logs = join(home,"brain",id,".system_generated/logs"), line = JSON.parse(at("--settings") ?? "{}").statusLine;
appendFileSync(join(__dirname,"started.jsonl"),JSON.stringify(args) + "\\n");
let state = "initializing", asks = false, step = Date.now(), typed = "", pasted = false, work, last = Promise.resolve();
const note = (source, type, content) => { mkdirSync(logs,{recursive:true}); appendFileSync(join(logs,"transcript.jsonl"),JSON.stringify({step_index:step++,source,type,created_at:new Date().toISOString(),content}) + "\\n"); };
const tell = () => { const data = JSON.stringify({conversation_id:id,agent_state:state,tool_confirmation_pending:asks,pending_input_count:0,email:"nobody@example.com"}); if (line) last = last.then(() => new Promise(done => {
    const own = process.platform === "win32" ? spawn("cmd.exe",["/d","/s","/c",'"' + line.command + '"'],{stdio:["pipe","ignore","inherit"],windowsHide:true,windowsVerbatimArguments:true}) : spawn("/bin/sh",["-c",line.command],{stdio:["pipe","ignore","inherit"]});
    own.on("close",done).on("error",done); own.stdin.on("error",() => {}).end(data); })); };
const draw = () => process.stdout.write("\\r\\x1b[K> " + typed.split("\\n").join(" | "));
function be(now, asking = false) { state = now; asks = asking; tell(); }
function rest() { clearTimeout(work); work = undefined; be("idle"); draw(); }
function answer(words) { note("MODEL","PLANNER_RESPONSE",words); process.stdout.write("\\r\\n" + words + "\\r\\n"); rest(); }
function begin(text) {
    note("USER_EXPLICIT","USER_INPUT","<USER_REQUEST>\\n" + text + "\\n</USER_REQUEST>\\n<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>"); process.stdout.write("\\r\\n"); be("working");
    // The last line of the user, or of what CCC typed for others.
    const words = [...text.matchAll(/부탁: ([^"\\n\\\\]+)/g)].at(-1)?.[1] ?? text.trim().split("\\n").at(-1);
    work = setTimeout(() => { if (words.includes("허락")) { be("tool_use",true); process.stdout.write("Run rm? (y/n) "); } else if (!words.includes("천천히")) answer("agy의 답: " + words); },1200);
}
process.stdin.setRawMode(true); process.stdout.write("\\x1b[?2004hAntigravity stand-in\\r\\n");
process.stdin.on("data",data => { for (const part of String(data).split(/(\\x1b\\[20[01]~|\\r|\\x03|\\x7f)/)) {
    if (part === "\\x1b[200~") pasted = true; else if (part === "\\x1b[201~") pasted = false;
    else if (part === "\\x03") { if (!work) process.exit(0); process.stdout.write("\\r\\nInterrupted\\r\\n"); rest(); }
    else if (asks) { if (part === "y") { be("working"); answer("agy의 답: 허락받아 했습니다"); } else if (part === "n") rest(); }
    else if (part === "\\r" && !pasted) { const text = typed; typed = ""; if (text.trim()) begin(text); }
    else if (part === "\\x7f") { typed = [...typed].slice(0,-1).join(""); draw(); } else if (part) { typed += part.replaceAll("\\r","\\n"); draw(); }
} });
const first = at("-i"); tell(); setTimeout(() => first ? begin(first) : rest(),800);`;

/** Answers OpenCode as a model would that can use the tools of CCC. */
export async function opencodeModel() {
    const seen = [], server = createServer(async (req,res) => {
        let body = ""; for await (const part of req) body += part;
        const {messages = [],tools = []} = body ? JSON.parse(body) : {}, textOf = m => typeof m?.content === "string" ? m.content : (m?.content ?? []).map(p => p.text ?? "").join("\n"), last = messages.at(-1);
        const turn = messages.slice(messages.findLastIndex(m => m.role === "assistant") + 1).map(textOf).join("\n"), text = last?.role === "user" ? turn : "", isSlow = /천천히(?![\s\S]*안녕)/.test(text), has = name => tools.some(t => t.function.name === name);
        const send = choice => res.write("data: " + JSON.stringify({id:"1",object:"chat.completion.chunk",created:1,model:"m",choices:[{index:0,...choice}]}) + "\n\n");
        const call = (name,input) => { send({delta:{role:"assistant",tool_calls:[{index:0,id:"c" + crypto.randomUUID(),type:"function",function:{name,arguments:JSON.stringify(input)}}]}}); send({delta:{},finish_reason:"tool_calls"}); };
        const say = words => { send({delta:{role:"assistant",content:words}}); send({delta:{},finish_reason:"stop"}); };
        res.writeHead(200,{"Content-Type":"text/event-stream"});
        if (tools.length) seen.push(turn);
        const [,tool,title] = /맡겨 (\w+): (.+)/.exec(text) ?? [], news = /(\w+의 답: [^"\\]+)/.exec(text);
        if (!tools.length) say("이름");
        else if (last.role === "tool") say("OpenCode의 답: 도구를 썼습니다. " + textOf(last).replace(/<tool-repair>[\s\S]*<\/tool-repair>/,"").trim().slice(0,80));
        else if (tool) call("ccc_agent_thread_start",{title,task:"부탁: " + title,tool,request_id:crypto.randomUUID()});
        else if (news) say("소식: " + news[1]);
        else if (isSlow) req.once("close",() => undefined);
        else if (text.includes("허락")) call(has("shell") ? "shell" : "bash",{command:"touch made-by-opencode",description:"파일 만들기"});
        else if (text.includes("골라")) call("question",{questions:[{question:"어느 색으로 할까요?",header:"색",options:[{label:"파랑",description:"차분함"},{label:"빨강",description:"눈에 띔"}]}]});
        else say("OpenCode의 답: " + (/부탁: ([^"\n\\]+)/.exec(text)?.[1] ?? textOf(last).trim().split("\n").at(-1)));
        if (!isSlow) res.end("data: [DONE]\n\n");
    });
    await new Promise(done => server.listen(0,"127.0.0.1",done));
    return {seen,close:() => { server.closeAllConnections(); server.close(); },
        settings:() => ({model:"day/m",permission:{bash:"ask",shell:"ask"},provider:{day:{npm:"@ai-sdk/openai-compatible",name:"day",options:{baseURL:"http://127.0.0.1:" + server.address().port + "/v1",apiKey:"x"},models:{m:{name:"m"}}}}})};
}
