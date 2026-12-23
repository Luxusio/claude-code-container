import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

export const slackPlugin = fileURLToPath(new URL("../../../plugins/slack",import.meta.url));
interface Message { ts: string; [key: string]: unknown }
/** Slack as far as its documents describe it. It is no proof about the real one. */
export function slackService() {
    const asked: {method: string; input: Record<string,string>; token?: string}[] = [], messages: Message[] = [];
    let next: ((method: string) => {status?: number; headers?: Record<string,string>; body?: object; drop?: "before" | "after"} | undefined) | undefined, count = 0, channelName = "alerts";
    const http = createServer((req,res) => {
        let text = "";
        req.on("data",(chunk: Buffer) => { text += chunk.toString(); }).on("end",() => {
            const method = req.url!.slice("/api/".length), input = Object.fromEntries(new URLSearchParams(text));
            asked.push({method,input,token:req.headers.authorization});
            const special = next?.(method);
            if (special?.drop === "before") return void req.socket.destroy();
            const answer = special?.body ?? own(method,input);
            if (special?.drop === "after") return void req.socket.destroy();
            res.writeHead(special?.status ?? 200,{"content-type":"application/json",...special?.headers}).end(JSON.stringify(answer));
        });
    });
    function own(method: string, input: Record<string,string>): object {
        if (method === "auth.test") return {ok:true,url:"https://shop.slack.com/",team:"Shop",user:"ccc",user_id:"UBOT00001",bot_id:"BBOT00001"};
        if (method === "chat.postMessage") {
            const ts = (Date.now() / 1000).toFixed(3) + String(++count).padStart(3,"0");
            messages.push({ts,...(input.thread_ts ? {thread_ts:input.thread_ts} : {}),user:"UBOT00001",bot_id:"BBOT00001",text:input.text,metadata:JSON.parse(input.metadata) as object});
            return {ok:true,channel:input.channel,ts};
        }
        if (method === "conversations.history") return {ok:true,messages:messages.filter(m => !m.thread_ts && m.ts > (input.oldest ?? "")).toReversed()};
        if (method === "conversations.replies") return {ok:true,messages:messages.filter(m => m.ts === input.ts || m.thread_ts === input.ts)};
        if (method === "conversations.list") return input.cursor ? {ok:true,channels:[{id:"C00000002",name:"alerts-dev",is_member:false}]}
            : {ok:true,channels:[{id:"C00000001",name:"alerts",is_member:true},{id:"C00000003",name:"random",is_member:true}],response_metadata:{next_cursor:"two"}};
        // Only where the bot is, in two parts like the real one may answer.
        if (method === "users.conversations") return input.cursor ? {ok:true,channels:[{id:"C00000003",name:"random"}]}
            : {ok:true,channels:[{id:"C00000001",name:channelName},{id:"G00000004",name:"ops",is_private:true}],response_metadata:{next_cursor:"two"}};
        if (method === "users.list") return {ok:true,members:[{id:"U00000001",name:"minsu",profile:{display_name:"민수"}},{id:"U00000002",name:"gone",deleted:true},{id:"UBOT00001",name:"ccc",is_bot:true},{id:"USLACKBOT",name:"slackbot"}]};
        return {ok:false,error:"unknown_method"};
    }
    return {http,asked,messages,answer(change: typeof next) { next = change; },rename(name: string) { channelName = name; },url:() => "http://127.0.0.1:" + (http.address() as AddressInfo).port,
        posted:() => messages.filter(m => m.bot_id === "BBOT00001")};
}
