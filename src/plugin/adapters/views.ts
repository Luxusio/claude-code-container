import { ErrorCode, McpError, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { CccError } from "../../failure/domain/index.js";
import { ExtensionError } from "../../extension/domain/index.js";
import { callerKey, isViewDomain, requestKey, type ViewDomains, type Plugin, type PluginView } from "../domain/index.js";
import type { RunningServer } from "./server.js";
import { changesNothing, isFor, toolsOf } from "./tools.js";

const answerLimit = 1024 * 1024, timeLimit = 30000;
const viewType = "text/html;profile=mcp-app";

function checkSize<T>(value: T): T {
    if (Buffer.byteLength(JSON.stringify(value)) > answerLimit) throw new ExtensionError("too-large","플러그인의 응답이 1MB를 넘습니다.");
    return value;
}
/** The words of the plugin, or that nobody knows how it ended. Whatever a plugin does wrong is no defect of CCC. */
function failure(error: unknown, hasEffect: boolean): Error {
    if (error instanceof CccError) return error;
    // Everything else comes from the pipe to a server that ends right now.
    const isLost = !(error instanceof McpError) || [ErrorCode.ConnectionClosed,ErrorCode.RequestTimeout].includes(error.code);
    if (isLost && hasEffect) return new ExtensionError("unconfirmed","플러그인이 응답하지 않아 변경되었는지 알 수 없습니다. 지금 상태를 확인하세요.");
    return new ExtensionError(isLost ? "not-responding" : "extension-error",isLost ? "플러그인이 응답하지 않습니다." : error.message.slice(0,500));
}
/** What a view declares, checked as a whole: leaving one out silently would only break the view. */
function domainsOf(value: unknown): ViewDomains {
    if (typeof value !== "object" || value === null) return {};
    return Object.fromEntries((["connectDomains","resourceDomains","frameDomains","baseUriDomains"] as const).map(name => {
        const list: unknown = (value as Record<string,unknown>)[name] ?? [];
        const wrong = Array.isArray(list) && list.length <= 50 ? (list as unknown[]).find(d => typeof d !== "string" || !isViewDomain(d)) : name;
        if (wrong !== undefined) throw new ExtensionError("manifest-invalid","화면이 쓰려는 주소를 허용할 수 없습니다: " + String(wrong).slice(0,200));
        return [name,list as string[]];
    }));
}

/** What the views of one plugin in one project may do. Every call is one of the user. */
export function viewPort(plugin: Plugin, running: RunningServer, project: string) {
    const caller = {[callerKey]:{user:true,project}};
    async function listed() {
        const client = await running.connect();
        try { return await toolsOf(client,plugin); }
        catch (error) { throw failure(error,false); }
    }
    async function tool(name: string): Promise<Tool> {
        const found = (await listed()).find(t => t.name === name);
        if (!found || !isFor("app",found)) throw new ExtensionError("not-allowed","이 화면이 부를 수 없는 도구입니다: " + name.slice(0,100));
        return found;
    }
    async function call(found: Tool, input: Record<string,unknown>, request?: string) {
        const client = await running.connect();
        try {
            const options = {timeout:timeLimit};
            return checkSize(await client.callTool({name:found.name,arguments:input,_meta:{...caller,...(request ? {[requestKey]:request} : {})}},undefined,options));
        } catch (error) { throw failure(error,request !== undefined); }
    }
    async function read(uri: string) {
        const client = await running.connect();
        try { return checkSize(await client.readResource({uri,_meta:caller},{timeout:timeLimit})); }
        catch (error) { throw failure(error,false); }
    }
    return {
        read,
        async open({tool:name}: PluginView) {
            const found = await tool(name), uri = (found._meta?.ui as {resourceUri?: unknown} | undefined)?.resourceUri;
            if (typeof uri !== "string" || !uri.startsWith("ui://")) throw new ExtensionError("manifest-invalid","화면을 여는 도구에 ui:// 주소가 없습니다: " + name);
            // CCC opens views again by itself, for example after a reconnection.
            if (!changesNothing(found)) throw new ExtensionError("manifest-invalid","화면을 여는 도구는 readOnlyHint여야 합니다: " + name);
            const state = plugin.state.map(s => s.replaceAll("{project}",project));
            // Before the first look, so that no change is missed between both.
            for (const s of state) await running.follow(s);
            const [{contents},result] = await Promise.all([read(uri),call(found,{})]);
            const page = contents.find(c => c.mimeType === viewType);
            if (!page) throw new ExtensionError("manifest-invalid","화면 리소스의 형식이 " + viewType + "이 아닙니다.");
            const html = "text" in page ? page.text : Buffer.from(page.blob,"base64").toString("utf8");
            return {html,domains:domainsOf((page._meta?.ui as {csp?: unknown} | undefined)?.csp),tool:found,result,state};
        },
        async ask(name: string, input: Record<string,unknown>) {
            const found = await tool(name);
            if (!changesNothing(found)) throw new ExtensionError("not-allowed","이 도구는 내용을 바꿉니다: " + name);
            return call(found,input);
        },
        async change(name: string, input: Record<string,unknown>, request: string) { return call(await tool(name),input,request); },
        /** The page sends a reading and a change in different ways. */
        reading:async () => (await listed()).filter(t => isFor("app",t) && changesNothing(t)).map(t => t.name),
    };
}
