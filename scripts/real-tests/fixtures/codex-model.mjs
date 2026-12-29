// A stand-in for the model behind the real Codex CLI, so that a test spends nothing of an account. It chooses by the words of the user.
import { createServer } from "node:http";

/** What the user or a tool said last, turn by turn. Codex also asks for a title of the conversation, which is left out. */
export const seen = [];
/** Every picture that reached the model, in order: its kind and its bytes. */
export const pictures = [];
/** Every question with the key that it came with. */
export const asked = [];
export const settings = (port, folder) => `model = "stand-in"
model_provider = "stand"
check_for_update_on_startup = false
approval_policy = "on-request"
[model_providers.stand]
name = "stand"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
[projects."${folder}"]
trust_level = "trusted"
`;
let n = 0;
function answerTo(request, script) {
    // What hooks add comes after it, as `developer`.
    const last = request.input.findLast(i => i.role === "user" || i.type === "function_call_output"), text = (last.content ?? []).map(c => c.text ?? "").join("\n");
    const say = value => ({type:"message",role:"assistant",id:"m" + n,content:[{type:"output_text",text:value}]});
    const use = (name,input) => ({type:"function_call",id:"f" + n,call_id:"call" + n,name,arguments:JSON.stringify(input)});
    if (text.includes("task title")) return {text:"",item:say("제목")};
    seen.push(last.type === "function_call_output" ? "result: " + (typeof last.output === "string" ? last.output : JSON.stringify(last.output)) : text);
    const fresh = request.input.slice(request.input.findLastIndex(i => i.type === "message" && i.role === "assistant" || i.type === "function_call") + 1);
    for (const {image_url:url} of fresh.flatMap(i => [i.content,i.output]).flatMap(c => Array.isArray(c) ? c : []).filter(c => c.type === "input_image")) {
        const [,type,data] = /^data:([^;]+);base64,(.*)$/s.exec(url) ?? [undefined,"address",""];
        pictures.push({type,data:Buffer.from(data,"base64")});
    }
    const own = script?.({text,request,use:(name,input,namespace) => ({...use(name,input),...namespace ? {namespace} : {}})});
    if (own) return {text,item:typeof own === "string" ? say(own) : own};
    if (last.type === "function_call_output") return {text,item:say("결과를 받았습니다. " + seen.at(-1).slice(0,300))};
    // Codex looks at a picture by its path.
    const files = [...text.matchAll(/^- (\/.*|[A-Za-z]:\\.*)$/gm)].map(m => m[1]).filter(path => /\.(?:png|jpe?g|gif|webp)$/i.test(path));
    if (files.length) return {text,item:files.map((path,i) => ({...use("view_image",{path}),id:"f" + n + "-" + i,call_id:"call" + n + "-" + i}))};
    // In a container Codex never asks, and refuses a command that wants to.
    if (text.includes("컨테이너에서 명령")) return {text,item:use("exec_command",{cmd:"touch made-by-codex"})};
    if (text.includes("명령")) return {text,item:use("exec_command",{cmd:"touch made-by-codex",sandbox_permissions:"require_escalated",justification:"파일 만들기"})};
    return {text,item:say("답: " + text.trim().split("\n").at(-1).slice(0,60))};
}
/** `script`: answers for one test. It gets the last words, the request and `use(name,input,namespace)`, and returns a text, a use of a tool, `{refused: status, error}` or nothing. */
export async function model(script) {
    let isAway = false;
    const server = createServer((req,res) => {
        if (isAway) return void req.socket.destroy();
        let body = "";
        // A character can come in two pieces.
        req.setEncoding("utf8").on("data",d => { body += d; }).on("end",() => {
            if (!req.url.endsWith("/responses")) return res.writeHead(404).end();
            n++;
            const {text,item} = answerTo(JSON.parse(body),script), response = {id:"r" + n,usage:{input_tokens:1,output_tokens:1,total_tokens:2}};
            asked.push({key:req.headers.authorization?.replace("Bearer ",""),text});
            setTimeout(() => {
                if (item.refused) return res.writeHead(item.refused,{"content-type":"application/json"}).end(JSON.stringify({error:item.error}));
                res.writeHead(200,{"content-type":"text/event-stream"});
                const events = [item].flat().flatMap((one,output_index) => [["response.output_item.added",{output_index,item:{...one,...(one.content ? {content:[]} : {})}}],["response.output_item.done",{output_index,item:one}]]);
                for (const [type,data] of [["response.created",{response:{id:response.id}}],...events,["response.completed",{response}]]) res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
                res.end();
            },text.includes("오래") ? text.includes("할 일: ") && Number(process.env.STAND_IN_LONG) || 8000 : 50);
        });
    });
    await new Promise(done => server.listen(0,"127.0.0.1",done));
    return {port:server.address().port,/** Nobody reaches it until it is back. */ away(is) { isAway = is; if (is) server.closeAllConnections(); },close() { server.closeAllConnections(); server.close(); }};
}
