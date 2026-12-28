// A stand-in for the model behind the real Codex CLI, so that a test spends nothing of an account. It chooses by the words of the user.
import { createServer } from "node:http";
import { pictureOf } from "./claude-model.mjs";

/** What the user or a tool said last, turn by turn. Codex also asks for a title of the conversation, which is left out. */
export const seen = [];
/** The pictures that came with it, see `pictureOf`. */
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
function answerTo(request) {
    // What hooks add comes after it, as `developer`.
    const last = request.input.findLast(i => i.role === "user" || i.type === "function_call_output"), text = (last.content ?? []).map(c => c.text ?? "").join("\n");
    const say = value => ({type:"message",role:"assistant",id:"m" + n,content:[{type:"output_text",text:value}]});
    const use = (name,input) => ({type:"function_call",id:"f" + n,call_id:"call" + n,name,arguments:JSON.stringify(input)});
    if (text.includes("task title")) return {text:"",item:say("제목")};
    seen.push(last.type === "function_call_output" ? "result: " + (typeof last.output === "string" ? last.output : JSON.stringify(last.output)) : text);
    for (const {type,image_url} of [last.content,last.output].flatMap(c => Array.isArray(c) ? c : [])) if (type === "input_image") pictures.push(pictureOf(image_url.split(",")[1],/^data:([^;]+)/.exec(image_url)[1]));
    // Codex gets files as paths. A model that is to look at a picture opens it.
    const picture = /그림[\s\S]*^- (.*\.(?:png|jpg))$/m.exec(text)?.[1];
    if (picture && last.type !== "function_call_output") return {text,item:use("view_image",{path:picture})};
    if (last.type === "function_call_output") return {text,item:say("결과를 받았습니다. " + seen.at(-1).slice(0,300))};
    if (text.includes("명령")) return {text,item:use("exec_command",{cmd:"touch made-by-codex",sandbox_permissions:"require_escalated",justification:"파일 만들기"})};
    return {text,item:say("답: " + text.trim().split("\n").at(-1).slice(0,60))};
}
export async function model() {
    const server = createServer((req,res) => {
        let body = "";
        // A character can come in two pieces.
        req.setEncoding("utf8").on("data",d => { body += d; }).on("end",() => {
            if (!req.url.endsWith("/responses")) return res.writeHead(404).end();
            n++;
            const {text,item} = answerTo(JSON.parse(body)), response = {id:"r" + n,usage:{input_tokens:1,output_tokens:1,total_tokens:2}};
            asked.push({key:req.headers.authorization?.replace("Bearer ",""),text});
            setTimeout(() => {
                res.writeHead(200,{"content-type":"text/event-stream"});
                for (const [type,data] of [["response.created",{response:{id:response.id}}],["response.output_item.added",{output_index:0,item:{...item,...(item.content ? {content:[]} : {})}}],
                    ["response.output_item.done",{output_index:0,item}],["response.completed",{response}]]) res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data})}\n\n`);
                res.end();
            },text.includes("오래") ? 8000 : 50);
        });
    });
    await new Promise(done => server.listen(0,"127.0.0.1",done));
    return {port:server.address().port,close() { server.closeAllConnections(); server.close(); }};
}
