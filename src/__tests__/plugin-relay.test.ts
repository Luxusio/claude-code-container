import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { coordinator, type Coordinator } from "../agent/adapters/server.js";
import { createServers, type Servers } from "../plugin/composition/servers.js";
import type { Plugin } from "../plugin/domain/index.js";

const root = fileURLToPath(new URL("../../packages/plugin-sdk/example", import.meta.url));
const notes: Plugin = {name:"notes",title:"메모",version:"0.1.0",description:"",permissions:["session.read"],sessionState:"notes_sessions",skills:["notes"],settings:[],provides:[],domains:[],automations:[],needs:[],server:"notes",views:[],state:[],
    servers:{notes:{type:"stdio",command:process.execPath,args:["${PLUGIN_ROOT}/server/main.mjs"],env:{},cwd:"${PLUGIN_ROOT}"}}};
const spaces: Record<string,string> = {home:"personal",blog:"personal",office:"acme"};
let data: string, plugins: Servers, open: Coordinator[], clients: Client[];
beforeEach(() => {
    data = mkdtempSync(join(tmpdir(),"ccc-plugin-"));
    plugins = createServers({enabled:project => project === "bare" ? [] : [{plugin:notes,root,revision:"1"}],space:project => spaces[project],data:() => data,report:() => undefined});
    open = []; clients = [];
});
afterEach(async () => {
    await Promise.all(clients.map(c => c.close()));
    for (const c of open) c.shutdown();
    await plugins.stop();
    rmSync(data,{recursive:true,force:true});
});
/** A session of this project, connected as its CLI would be. */
async function session(project: string, name = "notes") {
    const agents = coordinator(() => () => undefined,undefined,undefined,{plugins:{names:() => plugins.names(project),answer:(plugin,id,...request) => plugins.answer(plugin,{session:id,project},...request)}});
    open.push(agents);
    await new Promise<void>(done => agents.server.listen(0,"127.0.0.1",done));
    const {id,key} = agents.open("claude"), {port} = agents.server.address() as AddressInfo;
    const client = new Client({name:"test",version:"1"});
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/plugin/${name}`),{requestInit:{headers:{Authorization:"Bearer " + key}}}));
    clients.push(client);
    return {id,async call(tool: string, input: Record<string,unknown> = {}, _meta?: Record<string,unknown>) {
        const {content,isError} = await client.callTool({name:tool,arguments:input,_meta}) as {content: {text: string}[]; isError?: boolean};
        return isError ? content[0].text : JSON.parse(content[0].text);
    },tools:async () => (await client.listTools()).tools.map(t => t.name)};
}

it("shares one server between the sessions of a space", async () => {
    const [a,b] = await Promise.all([session("home"),session("blog")]);
    await a.call("notes_add",{text:"hello"});
    const [first,second] = [await a.call("notes_list"),await b.call("notes_list")];
    expect(second.server).toBe(first.server);
    expect(second.notes).toMatchObject([{text:"hello",by:a.id}]);
});
it("keeps the data and the server of another space apart", async () => {
    const [mine,theirs] = [await session("home"),await session("office")];
    await mine.call("notes_add",{text:"private"});
    const [own,other] = [await mine.call("notes_list"),await theirs.call("notes_list")];
    expect(other.notes).toEqual([]);
    expect(other.server).not.toBe(own.server);
    expect(readFileSync(join(data,"personal","notes","notes.json"),"utf8")).toContain("private");
});
it("says itself who calls, whatever the client claims", async () => {
    const a = await session("home");
    expect((await a.call("notes_add",{text:"x"},{"io.github.luxusio.ccc/caller":{session:"someone",project:"office"}})).by).toBe(a.id);
});
it("hides and refuses the tools that are not for a model", async () => {
    const a = await session("home");
    expect(await a.tools()).toEqual(["notes_add","notes_list","notes_open"]);
    await expect(a.call("notes_clear")).rejects.toThrow("Unknown tool");
    await expect(a.call("notes_sessions")).rejects.toThrow("Unknown tool");
});
it("offers nothing where the plugin is off, and nothing under another name", async () => {
    await expect(session("bare")).rejects.toThrow();
    await expect(session("home","other")).rejects.toThrow();
    expect([plugins.names("home"),plugins.names("bare")]).toEqual([["notes"],[]]);
});
it("starts a server again that ended, and gives up after three ends", async () => {
    const a = await session("home");
    await a.call("notes_add",{text:"kept"});
    for (let end = 0; end < 3; end++) {
        const {server,notes:kept} = await a.call("notes_list");
        expect(kept).toHaveLength(1);
        process.kill(server,"SIGKILL");
        await vi.waitFor(() => { expect(() => process.kill(server,0)).toThrow(); });
        await new Promise(done => setTimeout(done,50));
    }
    await expect(a.call("notes_list")).rejects.toThrow("다시 시작하지 않습니다");
});
