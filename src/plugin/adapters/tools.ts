import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { PluginError, type Plugin } from "../domain/index.js";

/** MCP Apps: a tool without the field is for the model and the view. */
export function isFor(who: "model" | "app", {_meta}: Tool) {
    const visibility = (_meta?.ui as {visibility?: unknown} | undefined)?.visibility;
    return !Array.isArray(visibility) || visibility.includes(who);
}
export const changesNothing = ({annotations}: Tool) => annotations?.readOnlyHint === true;

/** More than any server needs. A list that never ends would keep CCC reading for good. */
const most = {pages:100,tools:1000};
/** All tools except the one that only CCC calls. */
export async function toolsOf(client: Client, {sessionState}: Plugin) {
    const tools: Tool[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
        const page = await client.listTools({cursor});
        tools.push(...page.tools);
        cursor = page.nextCursor;
        if (cursor && (seen.has(cursor) || seen.size >= most.pages) || tools.length > most.tools)
            throw new PluginError("invalid","플러그인 서버의 도구 목록이 끝나지 않거나 너무 깁니다. 도구는 " + most.tools + "개까지 쓸 수 있습니다. 플러그인 제작자에게 알려 주세요.");
        if (cursor) seen.add(cursor);
    } while (cursor);
    return tools.filter(tool => tool.name !== sessionState);
}
