import { ExtensionError } from "./errors.js";
import { compatible, permissions, type Permission } from "./manifest.js";
import { checkPath, type SourceFile } from "./package.js";

export const pluginFile = "plugin.json", serversFile = "mcp.json";
/** The version of the CCC part of a plugin that this CCC offers. */
export const pluginApi = "0.1";
/** Where a plugin keeps what only CCC reads. Other clients ignore it. */
export const vendor = "io.github.luxusio.ccc";
/** Codex reads no later version, see DESIGN__next-stage.md. */
const schema = (name: "plugin" | "mcp") => "https://agent-plugins.org/schemas/1.0.0/" + name + ".schema.json";

/** What a manifest may say to CCC. A published API keeps every name and its meaning. */
export const vendorFields = ["api","title","permissions","sessionState","server","views","state"] as const;
/** In the `_meta` of every call: `{session, project}`, or `{user: true, project}` for a view. Set by CCC, never by who calls. */
export const callerKey = vendor + "/caller";
/** In the `_meta` of a changing call of a view: a UUID, the same for the same press of a button. */
export const requestKey = vendor + "/request";
/** In the host context of a view: false while the page has no connection. Changes are refused then. */
export const onlineKey = vendor + "/online";
/** Tells a view that a resource named in `state` changed: `{uri}`. MCP Apps has no message for this. */
export const stateChanged = vendor + "/notifications/state-changed";

export interface LocalServer { type: "stdio"; command: string; args: string[]; env: Record<string,string>; cwd: string }
export interface RemoteServer { type: "streamable-http"; url: string; headers: Record<string,string> }
export type PluginServer = LocalServer | RemoteServer;
/** A screen. Opening it calls `tool`, which must change nothing and name a `ui://` resource. */
export interface PluginView { id: string; title: string; tool: string }
export interface Plugin {
    name: string;
    title: string;
    version: string;
    description: string;
    author?: string;
    permissions: Permission[];
    /** The tool that CCC tells about sessions. Neither a model nor a view may call it. */
    sessionState?: string;
    /** The server that `views`, `state` and `sessionState` are about. */
    server?: string;
    views: PluginView[];
    /** Addresses of resources whose changes the views hear about. `{project}` is the ID of the shown project. */
    state: string[];
    servers: Record<string,PluginServer>;
    /** Names of the folders under `skills`. */
    skills: string[];
}

const refuse = (file: string, reason: string): never => { throw new ExtensionError("manifest-invalid",file + ": " + reason); };
type Data = Record<string,unknown>;
const isObject = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(v => typeof v === "string");
const isTextMap = (value: unknown): value is Record<string,string> => isObject(value) && Object.values(value).every(v => typeof v === "string");

function readObject(file: string, bytes: Uint8Array): Data {
    let value: unknown;
    try { value = JSON.parse(new TextDecoder().decode(bytes)); } catch { return refuse(file,"올바른 JSON이 아닙니다."); }
    return isObject(value) ? value : refuse(file,"객체가 필요합니다.");
}
function onlyKnown(file: string, value: Data, known: readonly string[]) {
    for (const key of Object.keys(value)) if (!known.includes(key)) refuse(file,"모르는 항목입니다: " + key.slice(0,60));
}
function text(file: string, value: unknown, name: string, limit: number): string {
    if (typeof value === "string" && value.trim() && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value)) return value;
    return refuse(file,name + " 값을 확인하세요.");
}

const roots = ["${PLUGIN_ROOT}","${PLUGIN_DATA}"];
/** Inside the plugin or its data. The caller replaces the placeholders. */
function folder(value: unknown): string {
    if (value === undefined) return roots[0];
    if (typeof value !== "string") return refuse(serversFile,"cwd 값을 확인하세요.");
    const path = value.startsWith("./") ? roots[0] + value.slice(1) : value;
    const root = roots.find(r => path === r || path.startsWith(r + "/"));
    if (!root) return refuse(serversFile,"cwd는 플러그인 폴더나 데이터 폴더 안이어야 합니다.");
    const inside = path.slice(root.length + 1).replace(/\/$/,"");
    if (inside) checkPath(inside);
    return inside ? root + "/" + inside : root;
}
function localServer(name: string, value: Data, files: ReadonlySet<string>): LocalServer {
    onlyKnown(serversFile,value,["type","command","args","env","cwd"]);
    const command = text(serversFile,value.command,name + "의 command",400), {args = [],env = {}} = value;
    if (command.startsWith("./")) {
        checkPath(command.slice(2));
        if (!files.has(command.slice(2))) refuse(serversFile,"실행 파일이 없습니다: " + command);
    } else if (/[\s/\\]/.test(command)) refuse(serversFile,name + "의 command는 프로그램 이름이나 ./로 시작하는 경로 하나여야 합니다.");
    if (!isTexts(args) || !isTextMap(env)) return refuse(serversFile,name + "의 args나 env를 확인하세요.");
    if (Object.keys(env).some(key => /^PLUGIN_(ROOT|DATA)$/i.test(key))) refuse(serversFile,"PLUGIN_ROOT와 PLUGIN_DATA는 CCC가 정합니다.");
    return {type:"stdio",command,args,env,cwd:folder(value.cwd)};
}
const isLoopback = (host: string) => host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);
function remoteServer(name: string, value: Data): RemoteServer {
    onlyKnown(serversFile,value,["type","url","headers"]);
    const address = text(serversFile,value.url,name + "의 url",2000), {headers = {}} = value;
    const url = URL.canParse(address) ? new URL(address) : refuse(serversFile,name + "의 url을 확인하세요.");
    const isSafe = url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname));
    if (!isSafe || url.username || url.password || url.hash) refuse(serversFile,name + "의 url은 사용자 정보가 없는 https 주소여야 합니다.");
    if (!isTextMap(headers)) return refuse(serversFile,name + "의 headers를 확인하세요.");
    return {type:"streamable-http",url:address,headers};
}
function readServers(file: SourceFile | undefined, files: ReadonlySet<string>): Record<string,PluginServer> {
    if (!file) return {};
    const value = readObject(serversFile,file.bytes);
    onlyKnown(serversFile,value,["$schema","mcpServers"]);
    if (value.$schema !== schema("mcp")) refuse(serversFile,"이 CCC는 Agent Plugins 1.0.0만 읽습니다.");
    if (!isObject(value.mcpServers)) return refuse(serversFile,"mcpServers가 필요합니다.");
    return Object.fromEntries(Object.entries(value.mcpServers).map(([name,server]) => {
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) || !isObject(server)) return refuse(serversFile,"서버 이름이나 내용을 확인하세요: " + name.slice(0,60));
        if (server.type === "stdio") return [name,localServer(name,server,files)];
        if (server.type === "streamable-http") return [name,remoteServer(name,server)];
        return refuse(serversFile,name + "의 연결 방식을 지원하지 않습니다.");
    }));
}

function readViews(value: unknown): PluginView[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 20) return refuse(pluginFile,"views 목록을 확인하세요.");
    const views = value.map((view: unknown) => {
        if (!isObject(view)) return refuse(pluginFile,"views의 항목은 객체여야 합니다.");
        onlyKnown(pluginFile,view,["id","title","tool","place"]);
        const id = text(pluginFile,view.id,"views.id",64);
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) refuse(pluginFile,"views.id를 확인하세요: " + id);
        if (JSON.stringify(view.place ?? ["panel"]) !== '["panel"]') refuse(pluginFile,"views.place는 아직 panel만 지원합니다.");
        return {id,title:text(pluginFile,view.title,"views.title",100),tool:text(pluginFile,view.tool,"views.tool",128)};
    });
    if (new Set(views.map(v => v.id)).size !== views.length) refuse(pluginFile,"views.id가 겹칩니다.");
    return views;
}
function readState(value: unknown): string[] {
    if (value === undefined) return [];
    if (!isTexts(value) || value.length > 20) return refuse(pluginFile,"state 목록을 확인하세요.");
    for (const uri of value) if (!/^[a-z][a-z0-9+.-]*:\/\/[^\s]{1,300}$/.test(uri)) refuse(pluginFile,"state의 주소를 확인하세요: " + uri.slice(0,60));
    return value;
}
/** One server needs no name. With several, whoever refers to one has to say which. */
function mainServer({server,views,state,sessionState}: Pick<Plugin,"server" | "views" | "state" | "sessionState">, servers: Plugin["servers"]) {
    const names = Object.keys(servers), chosen = server ?? (names.length === 1 ? names[0] : undefined);
    if (chosen !== undefined && !Object.hasOwn(servers,chosen)) refuse(pluginFile,"server가 mcp.json에 없습니다: " + chosen);
    if (!chosen && (views.length || state.length || sessionState)) refuse(pluginFile,"views, state, sessionState가 쓰는 server를 지정하세요.");
    return chosen;
}

function readVendor(name: string, extensions: unknown) {
    const none = {title:name,permissions:[] as Permission[],sessionState:undefined,server:undefined as string | undefined,views:[] as PluginView[],state:[] as string[]};
    if (extensions === undefined) return none;
    if (!isObject(extensions)) return refuse(pluginFile,"extensions는 객체여야 합니다.");
    const own = extensions[vendor];
    if (own === undefined) return none;
    if (!isObject(own)) return refuse(pluginFile,vendor + "는 객체여야 합니다.");
    // A part that this version does not carry out yet is refused, so that nothing is left out silently.
    onlyKnown(pluginFile,own,vendorFields);
    const api = text(pluginFile,own.api,"api",20), wanted = own.permissions ?? [];
    if (!/^\d+\.\d+$/.test(api)) refuse(pluginFile,"api는 0.1 형식으로 작성하세요.");
    if (!compatible(api,pluginApi)) throw new ExtensionError("incompatible","플러그인 API " + api + "가 필요하지만 이 CCC는 " + pluginApi + "를 제공합니다.");
    if (!isTexts(wanted)) return refuse(pluginFile,"permissions 목록이 필요합니다.");
    const unknown = wanted.find(p => !permissions.includes(p as Permission));
    if (unknown !== undefined) refuse(pluginFile,"이 CCC가 모르는 권한입니다: " + unknown.slice(0,60));
    const sessionState = own.sessionState === undefined ? undefined : text(pluginFile,own.sessionState,"sessionState",128);
    if (sessionState !== undefined && !wanted.includes("session.read")) refuse(pluginFile,"sessionState에는 session.read 권한이 필요합니다.");
    return {title:own.title === undefined ? name : text(pluginFile,own.title,"title",100),permissions:[...new Set(wanted as Permission[])],sessionState,
        server:own.server === undefined ? undefined : text(pluginFile,own.server,"server",64),views:readViews(own.views),state:readState(own.state)};
}

function readAuthor(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    return isObject(value) ? text(pluginFile,value.name,"author.name",200) : refuse(pluginFile,"author는 객체여야 합니다.");
}

/** Reads a package of the open format. Fails with the reason instead of leaving something out. */
export function parsePlugin(files: readonly SourceFile[]): Plugin {
    const byPath = new Map(files.map(f => [f.path,f])), paths = new Set(byPath.keys());
    const manifest = byPath.get(pluginFile);
    if (!manifest) throw new ExtensionError("manifest-invalid",pluginFile + " 파일이 없습니다.");
    const value = readObject(pluginFile,manifest.bytes);
    onlyKnown(pluginFile,value,["$schema","name","version","description","author","homepage","repository","license","keywords","extensions"]);
    if (value.$schema !== schema("plugin")) refuse(pluginFile,"이 CCC는 Agent Plugins 1.0.0만 읽습니다.");
    const name = text(pluginFile,value.name,"name",64);
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(name) || /--|\.\./.test(name)) refuse(pluginFile,"name은 소문자, 숫자, 점, 줄표로 작성하세요.");
    if (/^ccc([.-]|$)/.test(name)) refuse(pluginFile,"ccc로 시작하는 name은 기본 기능이 사용합니다.");
    const skills = [...new Set(files.flatMap(f => /^skills\/([^/]+)\/SKILL\.md$/.exec(f.path)?.[1] ?? []))].sort();
    const own = readVendor(name,value.extensions), servers = readServers(byPath.get(serversFile),paths);
    return {name,...own,server:mainServer(own,servers),
        version:value.version === undefined ? "" : text(pluginFile,value.version,"version",60),
        description:value.description === undefined ? "" : text(pluginFile,value.description,"description",1000),
        author:readAuthor(value.author),
        servers,skills};
}

/** The name a CLI shows for a server. Both CLIs accept only these characters. */
export function connectionName(plugin: string, server: string) {
    return (server === plugin ? plugin : plugin + "_" + server).replace(/[^A-Za-z0-9-]/g,"_");
}
