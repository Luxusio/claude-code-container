import { pathToFileURL } from "node:url";
import { inputTool, reportServer, reportTool } from "../domain/assignment.js";
import { unasked } from "./native.js";

/** What OpenCode adds to the settings of the user for one process (opencode.ai/docs/config). */
const variable = "OPENCODE_CONFIG_CONTENT";
interface Link {
    url: string;
    /** The plugin of CCC, as OpenCode sees its path. */ link: string;
    /** Names of the plugin servers it can reach. */ plugins?: readonly string[];
    /** Further folders that it may use. */ folders?: readonly string[];
    /** The conversation that it opens. */ conversation?: string;
    /** Its first words, if the link says them. */ first?: string;
    /** It reports the result of a task. */ reports?: boolean;
}
/** For the environment of an OpenCode that CCC starts. Settings that the user gives the same way stay, and those of CCC are added.
 *  Text there that is no such object is left alone: OpenCode itself says what is wrong with it. */
export function opencodeEnvironment({url,link,plugins = [],folders = [],conversation,first,reports = false}: Link, env: Readonly<Record<string,string>>): Record<string,string> {
    const given = env[variable];
    let own: Record<string,unknown> = {};
    if (given?.trim()) {
        try { own = JSON.parse(given) as typeof own; } catch { return {}; }
        if (typeof own !== "object" || own === null || Array.isArray(own)) return {};
    }
    const part = (name: string) => { const value = own[name]; return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string,unknown> : {}; };
    const server = (path: string) => ({type:"remote",url:url + path,headers:{Authorization:"Bearer {env:CCC_AGENT_KEY}"},oauth:false});
    const permission = typeof own.permission === "string" ? {"*":own.permission} : part("permission");
    const outside = permission.external_directory, more = folders.flatMap(folder => [folder,folder + "/**"]);
    return {[variable]:JSON.stringify({...own,
        plugin:[...Array.isArray(own.plugin) ? own.plugin as unknown[] : [],[link.startsWith("/") ? "file://" + encodeURI(link).replace(/[?#]/g,encodeURIComponent) : pathToFileURL(link).href,
            // OpenCode puts files and variables where these settings say {file:…} or {env:…}, also in the words of a user. Without a brace it finds none.
            {...(conversation ? {conversation} : {}),...(first ? {first:first.replaceAll("{","\u0001")} : {}),...(given ? {own:Buffer.from(given).toString("base64")} : {})}]],
        mcp:{...part("mcp"),[reportServer]:server("/mcp"),...Object.fromEntries(plugins.map(name => [name,server("/plugin/" + name)]))},
        // The last rule that fits counts.
        permission:{...permission,...Object.fromEntries([...unasked,...(reports ? [reportTool,inputTool] : [])].map(tool => [reportServer + "_" + tool,"allow"])),
            ...(more.length ? {external_directory:{...(typeof outside === "string" ? {"*":outside} : outside as object | undefined),...Object.fromEntries(more.map(folder => [folder,"allow"]))}} : {})},
    })};
}
