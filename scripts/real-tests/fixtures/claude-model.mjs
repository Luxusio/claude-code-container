// A stand-in for the model behind the real Claude CLI, so that a test spends nothing of an account. It chooses by the words of the user.
import { createServer } from "node:http";

/** What the CLI sent. `raw`: every text with the space around it. Of files that it read only the kinds of their parts are kept. */
export const seen = [];
/** Every picture that reached the model, in order: its kind and its bytes. */
export const pictures = [];
/** Every question with the key or login that it came with, and the tools that the CLI offered. */
export const asked = [];
export const key = "sk-ant-api03-" + "stand-in-".repeat(9) + "AA";
/** Answers of one test, asked before the usual ones: `({text, results, tools, use})` gives the parts of an answer, `{status, message, type, headers}` for a failure, or nothing. */
export const replies = [];
/** A new home in which the CLI asks nothing before its first turn. It names a folder with / on every system. */
export const settled = folder => ({hasCompletedOnboarding:true,lastOnboardingVersion:"9.9.9",theme:"light",customApiKeyResponses:{approved:[key.slice(-20)],rejected:[]},
    projects:{[folder.replaceAll("\\","/")]:{hasTrustDialogAccepted:true,hasCompletedProjectOnboarding:true}}});
export const environment = port => ({ANTHROPIC_BASE_URL:"http://127.0.0.1:" + port,ANTHROPIC_API_KEY:key,DISABLE_AUTOUPDATER:"1",CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1"});

const question = {question:"어디에 배포할까요?",header:"배포",multiSelect:false,options:[{label:"시험 서버",description:"안전합니다"},{label:"운영 서버",description:"바로 보입니다"}]};
const tool = ({tools}, name, input, use) => { const full = tools.find(t => t.name.endsWith("__" + name))?.name; return full ? use(full,input) : use("ToolSearch",{query:"select:mcp__ccc_agent__" + name}); };
const flat = m => typeof m.content === "string" ? [{type:"text",text:m.content}] : m.content;
/** What an agent makes of the one sentence of the user. */
const everyMorning = {trigger:{type:"schedule",settings:{time:"09:00",days:[0,1,2,3,4,5,6],zone:"Asia/Seoul"}},limit:1,notify:true,
    steps:[{id:"summary",type:"session.delegate",title:"변경 요약하기",input:{runtime:"claude",environment:"local",prompt:"이 저장소의 어제 변경을 요약하세요."}}]};
/** Sets up an automation as CCC asks for it, one tool after the other. */
function settingUp(request, use) {
    const began = request.messages.findLastIndex(m => m.role === "user" && flat(m).some(b => b.type === "text" && b.text.includes("The user wants a new automation in CCC.")));
    if (began < 0) return undefined;
    const used = request.messages.slice(began).filter(m => m.role === "assistant").flatMap(flat).filter(b => b.type === "tool_use").map(b => b.name.split("__").at(-1));
    if (!used.includes("automation_save")) return tool(request,"automation_save",{words:"매일 아침 저장소의 변경을 요약해 줘",name:"매일 변경 요약",definition:everyMorning},use);
    return used.includes("finish_task") ? undefined : tool(request,"finish_task",{result:"매일 아침 9시에 어제의 변경을 요약합니다."},use);
}
function answerTo(request, script) {
    const from = request.messages.findLastIndex(m => m.role === "assistant") + 1;
    const blocks = request.messages.slice(from).filter(m => m.role === "user").flatMap(m => typeof m.content === "string" ? [{type:"text",text:m.content}] : m.content);
    const raw = blocks.filter(b => b.type === "text").map(b => b.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g,"")).filter(t => t.trim()), text = raw.join("\n").trim();
    const results = blocks.filter(b => b.type === "tool_result").map(r => Array.isArray(r.content) ? r.content.map(c => c.type).join("+") : String(r.content).slice(0,300));
    const files = [...text.matchAll(/^- ((?:\/|[A-Za-z]:[\\/]).*)$/gm)].map(m => m[1]), use = (name,input,i = 0) => ({type:"tool_use",id:"toolu_" + Date.now() + i,name,input});
    const shown = blocks.flatMap(b => b.type === "tool_result" && Array.isArray(b.content) ? b.content : [b]).filter(b => b.type === "image");
    if (request.tools?.length) { seen.push({text,results,raw}); pictures.push(...shown.map(({source}) => ({type:source.media_type,data:Buffer.from(source.data ?? "","base64")}))); }
    if (!request.tools?.length) return {text,out:[{type:"text",text:"제목"}]};
    const given = blocks.filter(b => b.type === "tool_result").flatMap(r => Array.isArray(r.content) ? r.content.map(c => c.text ?? "") : [String(r.content)]);
    const own = script?.({text,results:given,request,use});
    if (own) return {text,out:typeof own === "string" ? [{type:"text",text:own}] : own};
    for (const reply of replies) { const out = reply({text,results,tools:request.tools.map(t => t.name),use}); if (out) return {text,out}; }
    const report = () => tool(request,"finish_task",{result:"맡은 일을 마쳤습니다."},use);
    const made = settingUp(request,use);
    if (made) return {text,out:[made]};
    // The tool that it looked up is there now. Claude Code names the tools of plugins only when the model looks for them.
    const found = blocks.flatMap(b => b.type === "tool_result" && Array.isArray(b.content) ? b.content : []).filter(c => c.type === "tool_reference").map(c => c.tool_name);
    if (found.length) return {text,out:[found.some(name => name.endsWith("finish_task")) ? report() : use(found[0],{text:"모델이 남긴 말"})]};
    if (results.length) return {text,out:[{type:"text",text:"결과를 받았습니다. " + results.join(", ")}]};
    if (files.length) return {text,out:files.map((file_path,i) => use("Read",{file_path},i))};
    if (text.includes("명령")) return {text,out:[use("Bash",{command:"touch made-by-claude",description:"파일 만들기"})]};
    if (text.includes("메모")) return {text,out:[use("ToolSearch",{query:"notes_add",max_results:1})]};
    // The main agent asks through CCC, which has the only tool of this name.
    const asks = text.includes("물어봐") && request.tools.find(t => t.name.endsWith("__ask_user"));
    if (asks) return {text,out:[use(asks.name,{question:question.question,choices:question.options.map(o => o.label)})]};
    // Work of an automation ends with a report, as its message says. Newer versions of the CLI name some tools only when they are looked up.
    if (text.includes("call the tool finish_task") && !text.includes("말없이")) return {text,out:[report()]};
    if (text.includes("골라")) return {text,out:[use("AskUserQuestion",{questions:[question]})]};
    return {text,out:[{type:"text",text:"답: " + text.split("\n").at(-1).slice(0,60)}]};
}
/** `script`: answers for one test. It gets the last words, the results of tools and `use(name,input)`, and returns a text, uses of tools or nothing.
 *  A text with `slow` comes line by line, two in a second. */
export async function model(script) {
    let last = "", isOffline = false, always = {};
    const server = createServer((req,res) => {
        if (isOffline) return void req.socket.destroy();
        let body = "";
        // A character can come in two pieces.
        req.setEncoding("utf8").on("data",d => { body += d; }).on("end",() => {
            const json = (status,value) => res.writeHead(status,{"content-type":"application/json"}).end(JSON.stringify(value));
            if (req.url.includes("count_tokens")) return json(200,{input_tokens:10});
            if (!req.url.startsWith("/v1/messages")) return json(404,{});
            const request = JSON.parse(body), {text,out} = answerTo(request,script);
            for (const [name,value] of Object.entries(always)) res.setHeader(name,value);
            if (request.tools?.length) last = body;
            if (request.tools?.length) asked.push({key:req.headers["x-api-key"] ?? req.headers.authorization?.replace("Bearer ",""),text,tools:request.tools.map(t => t.name)});
            if (out.status) { for (const [name,value] of Object.entries(out.headers ?? {})) res.setHeader(name,value); return json(out.status,{type:"error",error:{type:out.type ?? "api_error",message:out.message}}); }
            const stop_reason = out.some(c => c.type === "tool_use") ? "tool_use" : "end_turn";
            const message = {id:"msg_" + Date.now(),type:"message",role:"assistant",model:request.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:1}};
            const slow = out.some(c => c.slow), said = c => c.slow ? c.text.match(/[^\n]*\n|[^\n]+$/g) : [c.text];
            const events = [["message_start",{message}],...out.flatMap((c,index) => [["content_block_start",{index,content_block:c.type === "text" ? {type:"text",text:""} : {...c,input:{}}}],
                ...(c.type === "text" ? said(c).map(text => ({type:"text_delta",text})) : [{type:"input_json_delta",partial_json:JSON.stringify(c.input)}]).map(delta => ["content_block_delta",{index,delta}]),["content_block_stop",{index}]]),
                ["message_delta",{delta:{stop_reason,stop_sequence:null},usage:{output_tokens:5}}],["message_stop",{}]];
            setTimeout(async () => {
                if (!request.stream) return json(200,{...message,content:out,stop_reason});
                res.writeHead(200,{"content-type":"text/event-stream"});
                for (const [type,data] of events) { if (slow && data.delta?.type === "text_delta") await new Promise(done => setTimeout(done,500)); if (res.destroyed) return; res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`); }
                res.end();
            },text.includes("오래") && request.tools?.length ? text.includes("할 일: ") && Number(process.env.STAND_IN_LONG) || 8000 : 50);
        });
    });
    await new Promise(done => server.listen(0,"127.0.0.1",done));
    return {port:server.address().port,/** Whether the last turn told the model of this skill or tool. */ knows:name => last.includes(name),
        /** Without a network nothing answers, and what was under way breaks off. */ offline(is) { isOffline = is; if (is) server.closeAllConnections(); },
        /** Headers of every answer: the real service tells a subscriber what is used of the limits. */ tells(headers) { always = headers; },
        close() { server.closeAllConnections(); server.close(); }};
}
