// Small plugins for the checks that need one, in the format that an author writes.
const { mkdirSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");

const schema = name => "https://agent-plugins.org/schemas/1.0.0/" + name + ".schema.json";

/** An MCP server that offers one tool and one page for each view. */
function serverSource(views) {
    return `import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const views = ${JSON.stringify(views.map(v => v.id))}, page = id => ({uri:"ui://kit/" + id,mimeType:"text/html;profile=mcp-app"});
const answer = {
    initialize:({protocolVersion}) => ({protocolVersion,capabilities:{tools:{},resources:{}},serverInfo:{name:"kit",version:"1.0.0"}}),
    ping:() => ({}),
    "tools/list":() => ({tools:views.map(id => ({name:"open_" + id,description:"Opens " + id,inputSchema:{type:"object",properties:{}},annotations:{readOnlyHint:true},_meta:{ui:{resourceUri:page(id).uri}}}))}),
    "tools/call":() => ({content:[{type:"text",text:"{}"}]}),
    "resources/list":() => ({resources:views.map(id => ({...page(id),name:id}))}),
    "resources/read":({uri}) => ({contents:[{uri,mimeType:page("").mimeType,text:readFileSync(new URL("./" + uri.split("/").at(-1) + ".html",import.meta.url),"utf8")}]}),
};
for await (const line of createInterface({input:process.stdin})) {
    const {id,method,params} = JSON.parse(line);
    if (id === undefined) continue;
    const known = answer[method];
    process.stdout.write(JSON.stringify({jsonrpc:"2.0",id,...(known ? {result:known(params ?? {})} : {error:{code:-32601,message:"Method not found"}})}) + "\\n");
}
`;
}
/** What every view needs to be shown, and the theme of the page. */
const bridge = `<script>
addEventListener("message",({source,data}) => {
    if (source !== parent) return;
    const look = context => {
        if (context?.theme) document.documentElement.style.colorScheme = context.theme;
        for (const [name,value] of Object.entries(context?.styles?.variables ?? {})) document.documentElement.style.setProperty(name,value);
    };
    if (data.id === "start") { look(data.result.hostContext); parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/initialized",params:{}},"*"); }
    else if (data.method === "ui/notifications/host-context-changed") look(data.params);
    else if (data.method === "ui/resource-teardown") parent.postMessage({jsonrpc:"2.0",id:data.id,result:{}},"*");
});
parent.postMessage({jsonrpc:"2.0",id:"start",method:"ui/initialize",params:{protocolVersion:"2026-01-26",appInfo:{name:"kit",version:"1"},appCapabilities:{}}},"*");
</script>`;

/** Writes a plugin. `main`: source of its module. `views`: `{id,title,place,html}`. The rest are fields of the declaration for CCC. */
function writeKit(folder, {name,version = "1.0.0",description,main,views = [],...own}) {
    const files = {
        "plugin.json":JSON.stringify({$schema:schema("plugin"),name,version,...(description ? {description} : {}),extensions:{"io.github.luxusio.ccc":{api:"0.1",...own,
            ...(main === undefined ? {} : {main:"main.mjs"}),...(views.length ? {views:views.map(({id,title,place}) => ({id,title,tool:"open_" + id,place:place ?? ["panel"]}))} : {})}}}),
        ...(main === undefined ? {} : {"main.mjs":main}),
        ...(views.length ? {"mcp.json":JSON.stringify({$schema:schema("mcp"),mcpServers:{kit:{type:"stdio",command:"node",args:["${PLUGIN_ROOT}/server/main.mjs"]}}}),
            "server/main.mjs":serverSource(views),...Object.fromEntries(views.map(v => ["server/" + v.id + ".html",v.html + bridge]))} : {}),
    };
    for (const [path,text] of Object.entries(files)) {
        mkdirSync(dirname(join(folder,path)),{recursive:true});
        writeFileSync(join(folder,path),text);
    }
    return folder;
}
/** Adds the folder and turns the plugin on in every project, as after the question on its card. */
async function turnOn(api, path) {
    const {plugins} = await api("pluginConnect",{path}), plugin = plugins.find(e => e.waiting && e.source.path === path) ?? plugins.find(e => e.source.path === path);
    if (plugin.waiting) await api("pluginApprove",{plugin:plugin.id,revision:plugin.waiting.revision,permissions:plugin.waiting.permissions,projects:"all"});
    return plugin.id;
}
/** The document of a view. It lies in a frame of another address, which lies in the panel. */
const viewIn = (page, place) => page.frameLocator(place + " iframe").frameLocator("iframe");

module.exports = {writeKit,turnOn,viewIn};
