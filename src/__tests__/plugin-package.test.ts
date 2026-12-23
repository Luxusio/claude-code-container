import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { SourceFile } from "../extension/domain/index.js";
import { connectionName, parsePlugin, skillCopy } from "../plugin/domain/index.js";

const example = fileURLToPath(new URL("../../packages/extension-sdk/example-plugin", import.meta.url));
const files: SourceFile[] = readdirSync(example,{recursive:true,withFileTypes:true}).filter(e => e.isFile()).map(e => {
    const path = join(e.parentPath,e.name);
    return {path:path.slice(example.length + 1).split(sep).join("/"),bytes:readFileSync(path)};
});
const json = (path: string) => JSON.parse(new TextDecoder().decode(files.find(f => f.path === path)!.bytes));
/** The example with some JSON changed. */
function changed(path: string, change: (value: ReturnType<typeof json>) => void) {
    const value = json(path);
    change(value);
    return files.map(f => f.path === path ? {path,bytes:new TextEncoder().encode(JSON.stringify(value))} : f);
}
const ccc = "io.github.luxusio.ccc";

it("reads the example", () => {
    expect(parsePlugin(files)).toEqual({name:"notes",title:"메모",version:"0.2.0",description:expect.any(String),author:"CCC",permissions:["session.read"],sessionState:"notes_sessions",skills:["notes"],
        server:"notes",views:[{id:"board",title:"메모",tool:"notes_open"}],state:["notes://all"],
        servers:{notes:{type:"stdio",command:"node",args:["${PLUGIN_ROOT}/server/main.mjs"],env:{},cwd:"${PLUGIN_ROOT}"}}});
});
it("reads a package that knows nothing of CCC", () => {
    const plugin = parsePlugin(changed("plugin.json",v => { delete v.extensions; }));
    expect(plugin).toMatchObject({title:"notes",permissions:[]});
    expect(plugin.sessionState).toBeUndefined();
});
it.each<[string,string,(value: ReturnType<typeof json>) => void]>([
    ["another version of the format","plugin.json",v => { v.$schema = v.$schema.replace("1.0.0","1.1.0"); }],
    ["a reserved name","plugin.json",v => { v.name = "ccc-notes"; }],
    ["an unknown field","plugin.json",v => { v.hooks = {}; }],
    ["a part CCC does not carry out yet","plugin.json",v => { v.extensions[ccc].provides = []; }],
    ["a view in a place that does not exist yet","plugin.json",v => { v.extensions[ccc].views[0].place = ["widget"]; }],
    ["two views with one name","plugin.json",v => { v.extensions[ccc].views.push(v.extensions[ccc].views[0]); }],
    ["a view of an unknown server","plugin.json",v => { v.extensions[ccc].server = "other"; }],
    ["a view without a named server among several","mcp.json",v => { v.mcpServers.second = v.mcpServers.notes; }],
    ["a later API","plugin.json",v => { v.extensions[ccc].api = "0.2"; }],
    ["an unknown permission","plugin.json",v => { v.extensions[ccc].permissions.push("all"); }],
    ["session facts without the permission","plugin.json",v => { v.extensions[ccc].permissions = []; }],
    ["a command that leaves the package","mcp.json",v => { v.mcpServers.notes.command = "./../run"; }],
    ["a shell line as the command","mcp.json",v => { v.mcpServers.notes.command = "node main.mjs"; }],
    ["a missing program","mcp.json",v => { v.mcpServers.notes.command = "./server/none"; }],
    ["a working folder elsewhere","mcp.json",v => { v.mcpServers.notes.cwd = "${PLUGIN_ROOT}/../other"; }],
    ["its own data folder","mcp.json",v => { v.mcpServers.notes.env = {PLUGIN_DATA:"/tmp"}; }],
    ["an address without encryption","mcp.json",v => { v.mcpServers.notes = {type:"streamable-http",url:"http://example.com/mcp"}; }],
    ["an unknown transport","mcp.json",v => { v.mcpServers.notes = {type:"sse",url:"https://example.com/mcp"}; }],
])("refuses %s", (_what,path,change) => { expect(() => parsePlugin(changed(path,change))).toThrow(); });

it("gives a CLI the skills alone", () => {
    const plugin = parsePlugin(files);
    expect(skillCopy("claude",plugin,files).map(f => f.path)).toEqual([".claude-plugin/plugin.json","skills/notes/SKILL.md"]);
    const copy = skillCopy("codex",plugin,files);
    expect(copy.map(f => f.path)).toEqual(["plugin.json","skills/notes/SKILL.md"]);
    expect(parsePlugin(copy)).toMatchObject({name:"notes",servers:{},skills:["notes"]});
});
it("names connections with characters that both CLIs accept", () => {
    expect([connectionName("notes","notes"),connectionName("acme.work","db")]).toEqual(["notes","acme_work_db"]);
});
