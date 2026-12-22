import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator } from "../agent/adapters/server.js";

/** What sessions may do with each other, asked in the same way as a CLI and the page do. */
let host: ReturnType<typeof coordinator>, url: string;
let jobs: {key: string; finish: (ok: boolean, result: string) => void}[];
const cancel = vi.fn();
beforeEach(async () => {
    jobs = [];
    cancel.mockClear();
    host = coordinator((key,_provider,_text,finish) => { jobs.push({key,finish}); return cancel; });
    host.server.listen(0,"127.0.0.1");
    await once(host.server,"listening");
    url = "http://127.0.0.1:" + (host.server.address() as {port: number}).port;
});
afterEach(() => host.shutdown());

const post = (path: string, data: object, key = host.admin) => fetch(url + "/" + path,{method:"POST",body:JSON.stringify(data),
    headers:{Authorization:"Bearer " + key,"Content-Type":"application/json",Accept:"application/json, text/event-stream"}});
/** As the user in the page. */
async function user(path: string, data: object) {
    const answer = await post(path,data);
    expect(answer.ok,path).toBe(true);
    return await answer.json() as {id: string; key: string; phase?: string};
}
/** As a CLI. A refusal is its text. */
async function tool(key: string, name: string, args: object): Promise<any> {
    const answer = await post("mcp",{jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}},key);
    const {result:{content:[{text}],isError}} = await answer.json() as {result: {content: {text: string}[]; isError?: boolean}};
    return isError ? "refused: " + text : JSON.parse(text);
}
const refused = async (key: string, name: string, args: object) => String(await tool(key,name,args)).startsWith("refused: ");
async function family() {
    const parent = await user("open",{provider:"claude"}), child = await tool(parent.key,"spawn_agent",{provider:"codex",task:"review"}) as {id: string};
    return {parent,child:{id:child.id,...jobs[0]}};
}

it("lets a linked session write to a job of another one, but neither end it nor read its result", async () => {
    const {parent,child} = await family(), peer = await user("open",{provider:"claude"});
    await user("link",{id:peer.id,peer:child.id});
    expect(await refused(peer.key,"send_agent_message",{id:child.id,message:"안녕"})).toBe(false);
    for (const name of ["cancel_agent","get_agent_result"]) expect(await refused(peer.key,name,{id:child.id}),name).toBe(true);
    expect(await refused(child.key,"cancel_agent",{id:child.id})).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
    expect(await user("result",{id:child.id})).toMatchObject({phase:"running"});
    expect(await refused(parent.key,"cancel_agent",{id:child.id})).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
});

it("passes no message between parent and child after the user cut their link, but still the result", async () => {
    const {parent,child} = await family(), link = {id:child.id,peer:parent.id};
    const both = async () => [
        await refused(parent.key,"send_agent_message",{id:child.id,message:"아래로"}),
        await refused(child.key,"send_agent_message",{id:parent.id,message:"위로"}),
    ];
    expect(await both()).toEqual([false,false]);
    for (const {key} of [parent,child]) expect(await tool(key,"read_agent_inbox",{})).toHaveLength(1);
    await user("unlink",link);
    expect(await both()).toEqual([true,true]);
    for (const {key} of [parent,child]) expect(await tool(key,"read_agent_inbox",{})).toEqual([]);
    await user("link",link);
    expect(await both()).toEqual([false,false]);
    await user("unlink",link);
    child.finish(true,"verified");
    expect(await tool(parent.key,"get_agent_result",{id:child.id})).toMatchObject({result:"verified",phase:"completed"});
});
