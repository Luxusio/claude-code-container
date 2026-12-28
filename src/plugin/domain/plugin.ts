import { pluginsOf, readNeeds, readPrepared, skillsOf, type Need, type Prepared } from "./automations.js";
import { PluginError } from "./errors.js";
import { compatible, permissions, platforms, provided, type Permission, type Provided } from "./kinds.js";
import { checkPath, type SourceFile } from "./package.js";
import { checkSetting, settingTypes, type SettingDefinition } from "./settings.js";
import { isViewDomain } from "./view-domains.js";

export const pluginFile = "plugin.json", serversFile = "mcp.json";
/** The version of the CCC part of a plugin that this CCC offers. */
export const pluginApi = "0.2";
/** Where a plugin keeps what only CCC reads. Other clients ignore it. */
export const vendor = "io.github.luxusio.ccc";
/** Codex reads no later version, see DESIGN__next-stage.md. */
const schema = (name: "plugin" | "mcp") => "https://agent-plugins.org/schemas/1.0.0/" + name + ".schema.json";

/** What a manifest may say to CCC. A published API keeps every name and its meaning. */
export const vendorFields = ["api","title","platforms","permissions","settings","main","provides","sessionState","server","views","state","domains","automations","needs"] as const;
/** In the `_meta` of every call: `{session, project}`, `{user: true, project}` for a view, or `{main: true, project}` for the `main` of the same plugin. Set by CCC, never by who calls. */
export const callerKey = vendor + "/caller";
/** A view tells CCC that the user typed something into it. CCC adds that to every view. */
export const typedNotice = vendor + "/notifications/typed";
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
export interface PluginView { id: string; title: string; tool: string; place: ViewPlace[] }
export const viewPlaces = ["panel","widget"] as const;
export type ViewPlace = typeof viewPlaces[number];
export interface Plugin {
    name: string;
    title: string;
    version: string;
    description: string;
    author?: string;
    permissions: Permission[];
    /** What the user fills in. Known before anything of the plugin runs. */
    settings: SettingDefinition[];
    /** A module that changes CCC itself. It runs in a process of its own. */
    main?: string;
    /** The kinds `main` may register. */
    provides: Provided[];
    /** The tool that CCC tells about sessions. Neither a model nor a view may call it. */
    sessionState?: string;
    /** The server that `views`, `state` and `sessionState` are about. */
    server?: string;
    views: PluginView[];
    /** Addresses of resources whose changes the views hear about. `{project}` is the ID of the shown project. */
    state: string[];
    /** Other computers the views may reach. A view that declares more is not opened. */
    domains: string[];
    servers: Record<string,PluginServer>;
    /** Names of the folders under `skills`. */
    skills: string[];
    /** They start nothing by themselves. The user makes a copy of one and turns that on. */
    automations: Prepared[];
    /** Other plugins that the automations use. */
    needs: Need[];
}

const refuse = (file: string, reason: string): never => { throw new PluginError("manifest-invalid",file + ": " + reason); };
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
function folder(value: unknown, files: ReadonlySet<string>): string {
    if (value === undefined) return roots[0];
    if (typeof value !== "string") return refuse(serversFile,"cwd 값을 확인하세요.");
    const path = value.startsWith("./") ? roots[0] + value.slice(1) : value;
    const root = roots.find(r => path === r || path.startsWith(r + "/"));
    if (!root) return refuse(serversFile,"cwd는 플러그인 폴더나 데이터 폴더 안이어야 합니다.");
    const inside = path.slice(root.length + 1).replace(/\/$/,"");
    if (inside) checkPath(inside);
    // CCC makes the folders of the data.
    if (inside && root === roots[0] && ![...files].some(f => f.startsWith(inside + "/"))) refuse(serversFile,"cwd의 폴더가 플러그인에 없습니다: " + inside);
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
    return {type:"stdio",command,args,env,cwd:folder(value.cwd,files)};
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

function choices<T extends string>(value: unknown, name: string, allowed: readonly T[]): T[] {
    if (!isTexts(value)) return refuse(pluginFile,name + " 목록이 필요합니다.");
    const unknown = value.find(item => !allowed.includes(item as T));
    if (unknown !== undefined) refuse(pluginFile,name + "에 이 CCC가 모르는 값이 있습니다: " + unknown.slice(0,60));
    return [...new Set(value as T[])];
}
function readSettings(value: unknown): SettingDefinition[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 50) return refuse(pluginFile,"settings 목록을 확인하세요.");
    const settings = value.map((item: unknown): SettingDefinition => {
        if (!isObject(item)) return refuse(pluginFile,"settings의 항목은 객체여야 합니다.");
        onlyKnown(pluginFile,item,["key","title","type","choices","default","description","address","required","env"]);
        const key = text(pluginFile,item.key,"settings.key",80), {choices:offered,address,required,env} = item;
        const wrong = (name: string): never => refuse(pluginFile,"settings의 " + key + ": " + name + " 값을 확인하세요.");
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(key)) wrong("key");
        const type = settingTypes.find(t => t === item.type) ?? wrong("type");
        if ((type === "choice") !== (offered !== undefined) || (offered !== undefined && (!isTexts(offered) || !offered.length || offered.length > 100 || offered.some(c => c.length > 200)))) wrong("choices");
        if (address !== undefined && typeof address !== "boolean") wrong("address");
        if (required !== undefined && typeof required !== "boolean") wrong("required");
        // The first two say where the plugin lies. The others decide which program runs, before the plugin has a say.
        if (env !== undefined && (typeof env !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(env) || /^(PLUGIN_ROOT|PLUGIN_DATA|PATH|NODE_OPTIONS|LD_\w+|DYLD_\w+)$/i.test(env))) wrong("env");
        const definition: SettingDefinition = {key,type,title:text(pluginFile,item.title,"settings.title",120),
            ...(offered === undefined ? {} : {choices:offered as string[]}),...(typeof address === "boolean" ? {address} : {}),...(typeof required === "boolean" ? {required} : {}),...(env === undefined ? {} : {env:env as string}),
            ...(item.description === undefined ? {} : {description:text(pluginFile,item.description,"settings.description",500)})};
        if (item.default === undefined) return definition;
        if (type === "secret") wrong("default");
        try { return {...definition,default:checkSetting(definition,item.default)}; } catch { return wrong("default"); }
    });
    if (new Set(settings.map(s => s.key)).size !== settings.length) refuse(pluginFile,"settings.key가 겹칩니다.");
    const names = settings.flatMap(s => s.env ?? []);
    if (new Set(names).size !== names.length) refuse(pluginFile,"settings.env가 겹칩니다.");
    return settings;
}
function readMain(value: unknown, files: ReadonlySet<string>): string | undefined {
    if (value === undefined) return undefined;
    const main = text(pluginFile,value,"main",400);
    checkPath(main);
    if (!/\.m?js$/.test(main)) refuse(pluginFile,"main은 .js 또는 .mjs 파일이어야 합니다.");
    return files.has(main) ? main : refuse(pluginFile,"main 파일이 없습니다: " + main);
}
function readDomains(value: unknown): string[] {
    if (value === undefined) return [];
    if (!isTexts(value) || value.length > 50) return refuse(pluginFile,"domains 목록을 확인하세요.");
    const wrong = value.find(domain => !isViewDomain(domain));
    if (wrong !== undefined) refuse(pluginFile,"domains에는 https나 wss 주소만 쓸 수 있습니다: " + wrong.slice(0,100));
    return [...new Set(value)];
}
function readViews(value: unknown): PluginView[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 20) return refuse(pluginFile,"views 목록을 확인하세요.");
    const views = value.map((view: unknown) => {
        if (!isObject(view)) return refuse(pluginFile,"views의 항목은 객체여야 합니다.");
        onlyKnown(pluginFile,view,["id","title","tool","place"]);
        const id = text(pluginFile,view.id,"views.id",64);
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) refuse(pluginFile,"views.id를 확인하세요: " + id);
        const place = choices(view.place ?? ["panel"],"views.place",viewPlaces);
        if (!place.length) refuse(pluginFile,"views.place에 하나 이상 적으세요: " + id);
        return {id,title:text(pluginFile,view.title,"views.title",100),tool:text(pluginFile,view.tool,"views.tool",128),place};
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

/** Every automation is read now, so that a mistake is told to its author and not to somebody who wants to use it. */
function readAutomations(name: string, {automations,needs}: Data, files: ReadonlyMap<string,SourceFile>, skills: readonly string[]): Pick<Plugin,"automations" | "needs"> {
    const wrong = (reason: string) => refuse(pluginFile,reason), wanted = readNeeds(needs,wrong);
    if (automations !== undefined && (!isTexts(automations) || automations.length > 50)) return wrong("automations 목록을 확인하세요.");
    const all = [...new Set(automations ?? [])].map(path => {
        checkPath(path);
        const file = files.get(path), read = file ? readPrepared(path,readObject(path,file.bytes)) : wrong("automations의 파일이 없습니다: " + path.slice(0,200));
        const other = pluginsOf(read).find(plugin => plugin !== name && !wanted.some(n => n.plugin === plugin)), skill = skillsOf(read.definition,name).find(s => !skills.includes(s));
        if (other !== undefined) wrong("자동화 " + read.id + "가 쓰는 플러그인을 needs에 적으세요: " + other);
        if (skill !== undefined) wrong("자동화 " + read.id + "가 쓰는 스킬이 이 플러그인에 없습니다: " + skill);
        return read;
    });
    if (new Set(all.map(a => a.id)).size !== all.length) wrong("자동화의 id가 겹칩니다.");
    return {automations:all,needs:wanted.filter(n => n.plugin !== name)};
}

function checkVersion(own: Data) {
    const api = text(pluginFile,own.api,"api",20);
    if (!/^\d+\.\d+$/.test(api)) refuse(pluginFile,"api는 0.1 형식으로 작성하세요.");
    if (compatible(api,pluginApi)) return;
    const [major,minor] = api.split(".").map(Number), [ownMajor,ownMinor] = pluginApi.split(".").map(Number), isLater = major > ownMajor || major === ownMajor && minor > ownMinor;
    throw new PluginError("incompatible","이 플러그인은 플러그인 API " + api + "용이고, 이 CCC의 API는 " + pluginApi + "입니다. " + (isLater ? "CCC를 업데이트하세요." : "플러그인의 새 버전을 받으세요."));
}
/** What this CCC does not know, although the plugin says that it works with it. */
function unknownNames({permissions:granted,provides,settings,views}: Data): string[] {
    const list = (value: unknown) => Array.isArray(value) ? value as unknown[] : [], inside = (value: unknown, key: string) => list(value).map(item => (item as Data | null)?.[key]);
    const news = (names: unknown[], known: readonly string[]) => names.filter((n): n is string => typeof n === "string" && !known.includes(n));
    return [...news(list(granted),permissions),...news(list(provides),provided),...news(inside(settings,"type"),settingTypes),...news(inside(views,"place").flatMap(list),viewPlaces)];
}
/** For files that an earlier or later CCC installed. */
export function checkApi(files: readonly SourceFile[]) {
    const manifest = files.find(f => f.path === pluginFile), own = manifest && vendorPart(readObject(pluginFile,manifest.bytes).extensions);
    if (own?.api !== undefined) checkVersion(own);
    const news = own ? unknownNames(own) : [];
    if (news.length) throw new PluginError("incompatible","이 CCC가 모르는 기능을 씁니다: " + news.join(", ").slice(0,200) + ". CCC를 업데이트하세요.");
}

type Own = Pick<Plugin,"title" | "permissions" | "settings" | "main" | "provides" | "sessionState" | "server" | "views" | "state" | "domains">;
function readVendor(name: string, extensions: unknown, files: ReadonlySet<string>, platform: string): Own {
    if (extensions !== undefined && !isObject(extensions)) return refuse(pluginFile,"extensions는 객체여야 합니다.");
    const own = extensions?.[vendor];
    if (own === undefined) return {title:name,permissions:[],settings:[],provides:[],views:[],state:[],domains:[]};
    if (!isObject(own)) return refuse(pluginFile,vendor + "는 객체여야 합니다.");
    // First, because a plugin for a later CCC may have parts that this one does not know.
    checkVersion(own);
    // A part that this version does not carry out yet is refused, so that nothing is left out silently.
    onlyKnown(pluginFile,own,vendorFields);
    if (own.platforms !== undefined && !choices(own.platforms,"platforms",platforms).some(p => p === platform))
        throw new PluginError("incompatible","이 운영체제를 지원하지 않는 플러그인입니다.");
    const granted = choices(own.permissions ?? [],"permissions",permissions), main = readMain(own.main,files), provides = choices(own.provides ?? [],"provides",provided);
    if (provides.length && main === undefined) refuse(pluginFile,"provides의 기능을 등록할 main이 필요합니다.");
    if (provides.some(kind => kind === "runtimes" || kind === "environments") && !granted.includes("session.provide")) refuse(pluginFile,"runtimes와 environments에는 session.provide 권한이 필요합니다.");
    const sessionState = own.sessionState === undefined ? undefined : text(pluginFile,own.sessionState,"sessionState",128);
    if (sessionState !== undefined && !granted.includes("session.read")) refuse(pluginFile,"sessionState에는 session.read 권한이 필요합니다.");
    return {title:own.title === undefined ? name : text(pluginFile,own.title,"title",100),permissions:granted,settings:readSettings(own.settings),main,provides,sessionState,
        server:own.server === undefined ? undefined : text(pluginFile,own.server,"server",64),views:readViews(own.views),state:readState(own.state),domains:readDomains(own.domains)};
}

const vendorPart = (extensions: unknown): Data => { const own = isObject(extensions) ? extensions[vendor] : undefined; return isObject(own) ? own : {}; };
function readAuthor(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    return isObject(value) ? text(pluginFile,value.name,"author.name",200) : refuse(pluginFile,"author는 객체여야 합니다.");
}

/** Name of the manifest before `plugin.json`. It is not read. The message tells its author what to do. */
export const formerFile = "ccc-extension.json";
export const missingManifest = (hasFormer: boolean) => pluginFile + " 파일이 없습니다."
    + (hasFormer ? " " + formerFile + "은 더 이상 읽지 않습니다. 플러그인 안내의 '옛 형식에서 옮기기'를 따라 " + pluginFile + "을 만드세요." : "");
/** Reads a package of the open format for one operating system. Fails with the reason instead of leaving something out. */
export function parsePlugin(files: readonly SourceFile[], platform: string): Plugin {
    const byPath = new Map(files.map(f => [f.path,f])), paths = new Set(byPath.keys());
    const manifest = byPath.get(pluginFile);
    if (!manifest) throw new PluginError("manifest-invalid",missingManifest(byPath.has(formerFile)));
    const value = readObject(pluginFile,manifest.bytes);
    onlyKnown(pluginFile,value,["$schema","name","version","description","author","homepage","repository","license","keywords","extensions"]);
    if (value.$schema !== schema("plugin")) refuse(pluginFile,"이 CCC는 Agent Plugins 1.0.0만 읽습니다.");
    const name = text(pluginFile,value.name,"name",64);
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(name) || /--|\.\./.test(name)) refuse(pluginFile,"name은 소문자, 숫자, 점, 줄표로 작성하세요.");
    if (/^ccc([.-]|$)/.test(name)) refuse(pluginFile,"ccc로 시작하는 name은 기본 기능이 사용합니다.");
    const skills = [...new Set(files.flatMap(f => /^skills\/([^/]+)\/SKILL\.md$/.exec(f.path)?.[1] ?? []))].sort();
    const own = readVendor(name,value.extensions,paths,platform), servers = readServers(byPath.get(serversFile),paths);
    return {name,...own,server:mainServer(own,servers),
        version:value.version === undefined ? "" : text(pluginFile,value.version,"version",60),
        description:value.description === undefined ? "" : text(pluginFile,value.description,"description",1000),
        author:readAuthor(value.author),
        servers,skills,...readAutomations(name,vendorPart(value.extensions),byPath,skills)};
}

/** The name a CLI shows for a server. Both CLIs accept only these characters. */
export function connectionName(plugin: string, server: string) {
    return (server === plugin ? plugin : plugin + "_" + server).replace(/[^A-Za-z0-9-]/g,"_");
}
