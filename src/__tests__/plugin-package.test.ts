import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { SourceFile } from "../plugin/domain/index.js";
import { readYaml } from "../plugin/adapters/yaml.js";
import { checkRepository } from "../plugin/adapters/git-source.js";
import { checkApi, connectionName, parsePlugin, describeSkill, skillCopy } from "../plugin/domain/index.js";

const example = fileURLToPath(new URL("../../packages/plugin-sdk/example", import.meta.url));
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
    expect(parsePlugin(files,"linux")).toEqual({name:"notes",title:"메모",version:"1.0.0",description:expect.any(String),author:"CCC",permissions:["session.read","session.events"],sessionState:"notes_sessions",skills:["notes"],
        server:"notes",views:[{id:"board",title:"메모",tool:"notes_open",place:["panel","widget"]}],state:["notes://all"],domains:[],main:"main.mjs",provides:["steps","sessionListeners"],
        settings:[expect.objectContaining({key:"prefix",default:"기록"}),expect.objectContaining({key:"limit",env:"NOTES_LIMIT"}),expect.objectContaining({key:"ends"})],
        servers:{notes:{type:"stdio",command:"node",args:["${PLUGIN_ROOT}/server/main.mjs"],env:{},cwd:"${PLUGIN_ROOT}"}},automations:[],needs:[]});
});
it("reads a package that knows nothing of CCC", () => {
    const plugin = parsePlugin(changed("plugin.json",v => { delete v.extensions; }),"linux");
    expect(plugin).toMatchObject({title:"notes",permissions:[]});
    expect(plugin.sessionState).toBeUndefined();
});
it.each<[string,string,(value: ReturnType<typeof json>) => void]>([
    ["another version of the format","plugin.json",v => { v.$schema = v.$schema.replace("1.0.0","1.1.0"); }],
    ["a reserved name","plugin.json",v => { v.name = "ccc-notes"; }],
    ["an unknown field","plugin.json",v => { v.hooks = {}; }],
    ["a part CCC does not know","plugin.json",v => { v.extensions[ccc].hooks = []; }],
    ["something to register without code for it","plugin.json",v => { delete v.extensions[ccc].main; }],
    ["code outside the package","plugin.json",v => { v.extensions[ccc].main = "../main.mjs"; }],
    ["code that is not there","plugin.json",v => { v.extensions[ccc].main = "none.mjs"; }],
    ["code that needs a compiler","plugin.json",v => { v.extensions[ccc].main = "main.ts"; }],
    ["an unknown kind of contribution","plugin.json",v => { v.extensions[ccc].provides = ["queries"]; }],
    ["a runtime without its permission","plugin.json",v => { v.extensions[ccc].provides.push("runtimes"); }],
    ["another operating system","plugin.json",v => { v.extensions[ccc].platforms = ["win32"]; }],
    ["two settings with one key","plugin.json",v => { v.extensions[ccc].settings.push(v.extensions[ccc].settings[0]); }],
    ["a default of another type","plugin.json",v => { v.extensions[ccc].settings[1].default = "many"; }],
    ["a wrong address for its views","plugin.json",v => { v.extensions[ccc].domains = ["http://example.com"]; }],
    ["a view in a place that does not exist","plugin.json",v => { v.extensions[ccc].views[0].place = ["window"]; }],
    ["a view that is nowhere","plugin.json",v => { v.extensions[ccc].views[0].place = []; }],
    ["two views with one name","plugin.json",v => { v.extensions[ccc].views.push(v.extensions[ccc].views[0]); }],
    ["a view of an unknown server","plugin.json",v => { v.extensions[ccc].server = "other"; }],
    ["a view without a named server among several","mcp.json",v => { v.mcpServers.second = v.mcpServers.notes; }],
    ["a later API","plugin.json",v => { v.extensions[ccc].api = "0.3"; }],
    ["an unknown permission","plugin.json",v => { v.extensions[ccc].permissions.push("all"); }],
    ["session facts without the permission","plugin.json",v => { v.extensions[ccc].permissions = []; }],
    ["a command that leaves the package","mcp.json",v => { v.mcpServers.notes.command = "./../run"; }],
    ["a shell line as the command","mcp.json",v => { v.mcpServers.notes.command = "node main.mjs"; }],
    ["a missing program","mcp.json",v => { v.mcpServers.notes.command = "./server/none"; }],
    ["a working folder elsewhere","mcp.json",v => { v.mcpServers.notes.cwd = "${PLUGIN_ROOT}/../other"; }],
    ["its own data folder","mcp.json",v => { v.mcpServers.notes.env = {PLUGIN_DATA:"/tmp"}; }],
    ["an address without encryption","mcp.json",v => { v.mcpServers.notes = {type:"streamable-http",url:"http://example.com/mcp"}; }],
    ["an unknown transport","mcp.json",v => { v.mcpServers.notes = {type:"sse",url:"https://example.com/mcp"}; }],
])("refuses %s", (_what,path,change) => { expect(() => parsePlugin(changed(path,change),"linux")).toThrow(); });

it("tells the user of a plugin for a later CCC to update, whatever else is new in it", () => {
    const later = (change: object) => changed("plugin.json",v => { Object.assign(v.extensions[ccc],{api:"0.9",...change}); });
    for (const change of [{},{gestures:[]},{permissions:["everything"]}]) expect(() => parsePlugin(later(change),"linux")).toThrow(/API 0\.9용.*CCC를 업데이트하세요\.$/);
    expect(() => checkApi(later({}))).toThrow("API 0.9");
    expect(() => checkApi(files)).not.toThrow();
    // Whoever made it for a later CCC did not say so in `api`.
    for (const own of [{permissions:["project.read","moon.read"]},{provides:["moons"]},{settings:[{key:"a",title:"A",type:"moon"}]},{views:[{id:"v",title:"V",tool:"t",place:["moon"]}]}])
        expect(() => checkApi(changed("plugin.json",v => { Object.assign(v.extensions[ccc],own); }))).toThrow(/moon.*CCC를 업데이트/);
    expect(() => checkApi(changed("plugin.json",v => { delete v.extensions; }))).not.toThrow();
});
it.each(["https://token@github.com/a/b.git","https://user:pw@github.com/a/b.git"])("refuses the address %s of another plugin, as the installation does", from => {
    expect(() => parsePlugin(changed("plugin.json",v => { v.extensions[ccc].needs = [{plugin:"slack",from}]; }),"linux")).toThrow("로그인 정보");
    expect(() => checkRepository(from)).toThrow();
});

it("gives a CLI the skills alone", () => {
    const plugin = parsePlugin(files,"linux");
    expect(skillCopy("claude",plugin,files).map(f => f.path)).toEqual([".claude-plugin/plugin.json","skills/notes/SKILL.md"]);
    const copy = skillCopy("codex",plugin,files);
    expect(copy.map(f => f.path)).toEqual(["plugin.json","skills/notes/SKILL.md"]);
    expect(parsePlugin(copy,"linux")).toMatchObject({name:"notes",servers:{},skills:["notes"]});
});
it("names connections with characters that both CLIs accept", () => {
    expect([connectionName("notes","notes"),connectionName("acme.work","db")]).toEqual(["notes","acme_work_db"]);
});

it.each([
    ["plain","---\nname: fix\ndescription: >\n  Fixes\n  an issue\nargument-hint: \"[issue]\"\n---\nText",{command:"fix",description:"Fixes an issue",hint:"[issue]",callable:true,automatic:true}],
    ["a hint that YAML reads as a list","---\nargument-hint: [issue]\n---\nText",{command:"review",hint:"[issue]"}],
    ["no head","# Reviews a change\n\nMore",{command:"review",description:"Reviews a change",callable:true}],
    ["an empty head","---\n---\nText",{command:"review",description:"Text",callable:true}],
    ["Windows line ends","---\r\nname: fix\r\n---\r\nText\r\n",{command:"fix",description:"Text"}],
    ["not for the user","---\nuser-invocable: false\n---\nText",{callable:false,automatic:true}],
    ["only for the user","---\ndisable-model-invocation: true\n---\nText",{callable:true,automatic:false}],
    ["a head that cannot be read","---\nname: [\n---\nText",{command:"review",callable:false}],
    ["a name that would add words to a command","---\nname: fix now\n---\nText",{command:"review",callable:false}],
])("describes a skill with %s", (_,text,expected) => {
    expect(describeSkill("tools","review",text,readYaml)).toMatchObject({plugin:"tools",skill:"review",...expected});
});
