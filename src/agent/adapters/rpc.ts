import { Message, Role, SendMessageRequest } from "@a2a-js/sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Registry } from "../application/registry.js";
import { fitsContext, senders } from "./native.js";

export function envelope(contextId: string, text: string, messageId: string = randomUUID()) {
    return Message.toJSON(Message.fromJSON({contextId, messageId, role: "ROLE_USER", parts: [{text}]}));
}

export function send(registry: Registry, caller: string | undefined, params: unknown) {
    const message = SendMessageRequest.fromJSON(params).message;
    const content = message?.parts[0]?.content;
    if (!message?.messageId || message.role !== Role.ROLE_USER || message.taskId || message.parts.length !== 1
        || content?.$case !== "text" || typeof content.value !== "string") throw new Error("Expected one text message");
    // The sender's ID is kept, so a repetition is the same message.
    const {id, state} = registry.send(caller, message.contextId, content.value, message.messageId);
    return Message.toJSON(Message.fromJSON({messageId: id, contextId: message.contextId, role: "ROLE_AGENT", parts: [{text: state}]}));
}

/** `save` stores what changed before the agent hears that it happened. `more` adds the tools of other parts of CCC. `only`: there are no others. */
export async function agentTools(registry: Registry, caller: string, req: IncomingMessage, res: ServerResponse, body: unknown, save: () => void, more?: (server: McpServer) => void, only = false) {
    const server = new McpServer({name: "ccc-agent", version: "1.0.0"});
    const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
    const text = (data: unknown) => { save(); return {content: [{type: "text" as const, text: JSON.stringify(data)}]}; };
    const id = z.string().uuid();
    const messageId = z.string().min(1).max(128);
    const message = z.string().min(1).max(8192);
    if (!only) registerSessionTools();
    function registerSessionTools() {
    server.registerTool("spawn_agent", {
        description: "Delegate one task in this same project, within the limits the user set for this session (see list_child_agents). Child sessions share the working tree and keep running if this session ends.",
        inputSchema: {provider: z.enum(["claude","codex","antigravity"]), task: message,
            mode: z.enum(["job","terminal"]).optional().describe("job (default): runs the task and returns a result. terminal: stays open, the user can take part, and it answers through messages."),
            environment: z.enum(["local","docker"]).optional().describe("Default: where this session runs."),
            request_id: id.optional().describe("Use the same UUID when repeating a request whose answer was lost.")},
    }, async ({provider, task, mode, environment, request_id}) => text({id: await registry.delegate(caller, {provider, task, mode, environment, request: request_id})}));
    server.registerTool("list_child_agents", {description: "Show this session, linked sessions, parent and children. `create` is what this session may start, `receives` and `messages` whether a session can be sent a message. `unconfirmed`: CCC cannot tell yet whether that session opened."},
        () => text({self: caller, sessions: registry.list(caller)}));
    server.registerTool("get_agent_result", {inputSchema: {id}}, ({id}) => text(registry.result(caller, id)));
    server.registerTool("cancel_agent", {inputSchema: {id}}, ({id}) => {
        registry.cancel(caller, id);
        return text({state: "cancelling"});
    });
    server.registerTool("notify_operator", {
        description: "Request human input, report a conflict or a quota limit. Specify one decision, and offer its options as `choices` if there are a few. Omit secrets. The user's reply comes from \"operator\" via read_agent_inbox or the next prompt hook.",
        inputSchema: { kind: z.enum(["input","conflict","limit"]), text: z.string().trim().min(1).max(1000),
            choices: z.array(z.string().trim().min(1).max(80)).max(4).optional().describe("Short answers, in the language of the user, who can also write another one. The recommended one first.") },
    }, ({kind, text: question, choices}) => text({id: registry.attention(caller, kind, question, choices)}));
    server.registerTool("send_agent_message", {
        description: "Queue a text message for a linked session, parent or child. Queued does not mean read: the receiver gets it with its next prompt or when it reads its inbox.",
        inputSchema: {id, message, message_id: messageId.optional().describe("Your own ID for this message. Repeating it with the same text never sends twice.")},
    }, ({id, message, message_id}) => text(send(registry, caller, {message: envelope(id, message, message_id)})));
    server.registerTool("read_agent_inbox", {description: "Retrieve queued messages. " + senders + " `repeated` marks one that may have reached you before. Long messages come one at a time: call again while the answer says that more are waiting."},
        () => {
            // The CLIs cut long tool answers as well. One message alone is always short enough.
            const {messages, left} = registry.inbox(caller, true, (list, provider) => list.length === 1 || fitsContext(provider, JSON.stringify(list)));
            // Without a complete answer the messages stay queued.
            res.once("finish", () => registry.received(caller, messages.map(m => m.id)));
            const answer = text(messages);
            if (left) answer.content.push({type: "text", text: left + " more messages are waiting. Call read_agent_inbox again."});
            return answer;
        });
    server.registerTool("report_agent_message", {
        description: "Tell the sender that you have dealt with a message you received, or that you could not.",
        inputSchema: {message_id: messageId, outcome: z.enum(["processed","failed"])},
    }, ({message_id, outcome}) => text(registry.report(caller, message_id, outcome)));
    server.registerTool("get_message_states", {description: "How far the messages you sent got. queued: not read yet. received: its CLI took it. processed or failed: the receiver said so. undeliverable: it will not arrive. unconfirmed: its CLI fetched it, but it is not known whether it was read. Do not assume either."},
        () => text(registry.messages(caller).filter(m => m.from === caller).map(({id, to, state, reason, at, changed}) => ({id, to, state, reason, at, changed}))));
    }
    more?.(server);
    res.once("close", () => { void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
}
