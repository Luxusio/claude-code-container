// A stand-in for the model behind the real Claude CLI, so that a test spends nothing of an account. It chooses by the words of the user.
import { createServer } from "node:http";

/** What the CLI sent. `raw`: every text with the space around it. Of files that it read only the kinds of their parts are kept, and of pictures their size. */
export const seen = [];
/** Tells one picture from another: "300x160" of a PNG, otherwise its type. */
export function pictureOf(base64, type) {
    const bytes = Buffer.from(base64.slice(0,64),"base64");
    return bytes.subarray(1,4).toString("latin1") === "PNG" ? bytes.readUInt32BE(16) + "x" + bytes.readUInt32BE(20) : type;
}
/** Every question with the key or login that it came with, and the tools that the CLI offered. */
export const asked = [];
export const key = "sk-ant-api03-" + "stand-in-".repeat(9) + "AA";
/** Answers of one test, asked before the usual ones: `({text, results, tools, use})` gives the parts of an answer, `{status, message}` for a failure, or nothing. */
export const replies = [];
/** A new home in which the CLI asks nothing before its first turn. */
export const settled = folder => ({hasCompletedOnboarding:true,lastOnboardingVersion:"9.9.9",theme:"light",customApiKeyResponses:{approved:[key.slice(-20)],rejected:[]},
    // On Windows the CLI writes folders with "/".
    projects:{[folder.replaceAll("\\","/")]:{hasTrustDialogAccepted:true,hasCompletedProjectOnboarding:true}}});
export const environment = port => ({ANTHROPIC_BASE_URL:"http://127.0.0.1:" + port,ANTHROPIC_API_KEY:key,DISABLE_AUTOUPDATER:"1",CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:"1"});

const question = {question:"어디에 배포할까요?",header:"배포",multiSelect:false,options:[{label:"시험 서버",description:"안전합니다"},{label:"운영 서버",description:"바로 보입니다"}]};
function answerTo(request) {
    const from = request.messages.findLastIndex(m => m.role === "assistant") + 1;
    const blocks = request.messages.slice(from).filter(m => m.role === "user").flatMap(m => typeof m.content === "string" ? [{type:"text",text:m.content}] : m.content);
    const raw = blocks.filter(b => b.type === "text").map(b => b.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g,"")).filter(t => t.trim()), text = raw.join("\n").trim();
    const results = blocks.filter(b => b.type === "tool_result").map(r => Array.isArray(r.content) ? r.content.map(c => c.type).join("+") : String(r.content).slice(0,300));
    const files = [...text.matchAll(/^- ((?:\/|[A-Za-z]:[\\/]).*)$/gm)].map(m => m[1]), use = (name,input,i = 0) => ({type:"tool_use",id:"toolu_" + Date.now() + i,name,input});
    const pictures = blocks.flatMap(b => b.type === "tool_result" && Array.isArray(b.content) ? b.content : [b]).filter(b => b.type === "image").map(b => pictureOf(b.source.data,b.source.media_type));
    if (request.tools?.length) seen.push({text,results,pictures,raw});
    if (!request.tools?.length) return {text,out:[{type:"text",text:"제목"}]};
    for (const reply of replies) { const out = reply({text,results,tools:request.tools.map(t => t.name),use}); if (out) return {text,out}; }
    // Claude Code names the tools of plugins only when the model looks for them.
    const found = blocks.flatMap(b => b.type === "tool_result" && Array.isArray(b.content) ? b.content : []).find(c => c.type === "tool_reference");
    if (found) return {text,out:[use(found.tool_name,{text:"모델이 남긴 말"})]};
    if (results.length) return {text,out:[{type:"text",text:"결과를 받았습니다. " + results.join(", ")}]};
    if (files.length) return {text,out:files.map((file_path,i) => use("Read",{file_path},i))};
    if (text.includes("명령")) return {text,out:[use("Bash",{command:"touch made-by-claude",description:"파일 만들기"})]};
    if (text.includes("메모")) return {text,out:[use("ToolSearch",{query:"notes_add",max_results:1})]};
    // The main agent asks through CCC, which has the only tool of this name.
    const asks = text.includes("물어봐") && request.tools.find(t => t.name.endsWith("__ask_user"));
    if (asks) return {text,out:[use(asks.name,{question:question.question,choices:question.options.map(o => o.label)})]};
    if (text.includes("골라")) return {text,out:[use("AskUserQuestion",{questions:[question]})]};
    return {text,out:[{type:"text",text:"답: " + text.split("\n").at(-1).slice(0,60)}]};
}
export async function model() {
    const server = createServer((req,res) => {
        let body = "";
        // A character can come in two pieces.
        req.setEncoding("utf8").on("data",d => { body += d; }).on("end",() => {
            const json = (status,value) => res.writeHead(status,{"content-type":"application/json"}).end(JSON.stringify(value));
            if (req.url.includes("count_tokens")) return json(200,{input_tokens:10});
            if (!req.url.startsWith("/v1/messages")) return json(404,{});
            const request = JSON.parse(body), {text,out} = answerTo(request);
            if (request.tools?.length) asked.push({key:req.headers["x-api-key"] ?? req.headers.authorization?.replace("Bearer ",""),text,tools:request.tools.map(t => t.name)});
            if (out.status) return json(out.status,{type:"error",error:{type:"api_error",message:out.message}});
            const stop_reason = out.some(c => c.type === "tool_use") ? "tool_use" : "end_turn";
            const message = {id:"msg_" + Date.now(),type:"message",role:"assistant",model:request.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:1}};
            const events = [["message_start",{message}],...out.flatMap((c,index) => [["content_block_start",{index,content_block:c.type === "text" ? {type:"text",text:""} : {...c,input:{}}}],
                ["content_block_delta",{index,delta:c.type === "text" ? {type:"text_delta",text:c.text} : {type:"input_json_delta",partial_json:JSON.stringify(c.input)}}],["content_block_stop",{index}]]),
                ["message_delta",{delta:{stop_reason,stop_sequence:null},usage:{output_tokens:5}}],["message_stop",{}]];
            setTimeout(() => {
                if (!request.stream) return json(200,{...message,content:out,stop_reason});
                res.writeHead(200,{"content-type":"text/event-stream"});
                for (const [type,data] of events) res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
                res.end();
            },text.includes("오래") && request.tools?.length ? 8000 : 50);
        });
    });
    await new Promise(done => server.listen(0,"127.0.0.1",done));
    return {port:server.address().port,close() { server.closeAllConnections(); server.close(); }};
}
