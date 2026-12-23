import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { vendor, type Plugin } from "../domain/index.js";
import type { RunningServer } from "./server.js";

/** Who calls. Set by CCC from the key of the session, never from what a model wrote. */
export interface Caller { session: string; project: string }
const callerKey = vendor + "/caller";
const callLimit = 30 * 60000;

/** MCP Apps: a tool without the field is for the model and the view. */
function isForModel({_meta}: Tool) {
    const visibility = (_meta?.ui as {visibility?: unknown} | undefined)?.visibility;
    return !Array.isArray(visibility) || visibility.includes("model");
}

/** Answers one request of a session with the shared server of its space. */
export async function relay(plugin: Plugin, running: RunningServer, caller: Caller, req: IncomingMessage, res: ServerResponse, body: unknown) {
    const server = new Server({name:plugin.name,version:plugin.version || "0"},{capabilities:{tools:{}}});
    const transport = new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    const offered = async (): Promise<Tool[]> => {
        const client = await running.connect(), tools: Tool[] = [];
        let cursor: string | undefined;
        do {
            const page = await client.listTools({cursor});
            tools.push(...page.tools);
            cursor = page.nextCursor;
        } while (cursor);
        return tools.filter(tool => tool.name !== plugin.sessionState && isForModel(tool));
    };
    server.setRequestHandler(ListToolsRequestSchema,async () => ({tools:await offered()}));
    server.setRequestHandler(CallToolRequestSchema,async ({params},{signal}) => {
        // Hidden tools are refused here as well: a model can guess a name.
        const tool = (await offered()).find(t => t.name === params.name);
        if (!tool) throw new McpError(ErrorCode.InvalidParams,"Unknown tool: " + params.name);
        const client = await running.connect();
        try {
            return await client.callTool({name:params.name,arguments:params.arguments,_meta:{[callerKey]:caller}},undefined,{signal,timeout:callLimit});
        } catch (error) {
            if (!(error instanceof McpError) || ![ErrorCode.ConnectionClosed,ErrorCode.RequestTimeout].includes(error.code)) throw error;
            const isRead = tool.annotations?.readOnlyHint === true;
            const outcome = isRead ? "Nothing was changed. You may ask again." : "CCC does not know whether the change was made. Look at the current state before you repeat it.";
            return {isError:true,content:[{type:"text" as const,text:"The plugin gave no answer. " + outcome}]};
        }
    });
    res.once("close",() => { void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req,res,body);
}
