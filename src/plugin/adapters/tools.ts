import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Plugin } from "../domain/index.js";

/** MCP Apps: a tool without the field is for the model and the view. */
export function isFor(who: "model" | "app", {_meta}: Tool) {
    const visibility = (_meta?.ui as {visibility?: unknown} | undefined)?.visibility;
    return !Array.isArray(visibility) || visibility.includes(who);
}
export const changesNothing = ({annotations}: Tool) => annotations?.readOnlyHint === true;

/** All tools except the one that only CCC calls. */
export async function toolsOf(client: Client, {sessionState}: Plugin) {
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
        const page = await client.listTools({cursor});
        tools.push(...page.tools);
        cursor = page.nextCursor;
    } while (cursor);
    return tools.filter(tool => tool.name !== sessionState);
}
