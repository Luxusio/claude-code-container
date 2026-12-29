import { cut, list, longest, record, word, unknown, type TalkEntry, type Told } from "./entry.js";
import { piecesOf } from "./wrapped.js";

function about(input: string) {
    let given: Record<string,unknown> = {};
    try { given = record(JSON.parse(input)); } catch { /* a free text */ }
    const command = given.command ?? given.cmd, first = Array.isArray(command) ? command.at(-1) : command;
    const patch = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m.exec(input)?.[1];
    return cut((patch ?? (word(first) || word(given.path) || word(given.query) || word(given.question) || word(given.title) || word(given.thread) || word(record(list(given.questions)[0]).question) || (Object.keys(given).length ? "" : input))).trim().split("\n")[0],longest.about);
}
/** What Codex keeps for itself or says a second time. */
const quiet = new Set(["reasoning","agent_message","configuration_update","additional_tools","ghost_snapshot","compaction","context_compaction","tool_search_output"]);
const calls = new Set(["function_call","custom_tool_call","local_shell_call","web_search_call","tool_search_call","image_generation_call"]);
/** The tool of an MCP server goes by its short name, with the server beside it. Others can have the same short name. */
function toolOf({name,namespace}: Record<string,unknown>) {
    const server = /^mcp__(.+?)_*$/.exec(word(namespace))?.[1];
    return server === undefined ? word(name) : "mcp__" + server + "__" + word(name);
}
/** Codex calls its tools from a script, which stands in the file as one call of `exec`. What the script did follows as items with IDs like this. */
const byScript = /^exec-/;
function done(item: Record<string,unknown>, at: number): Told[] {
    const id = word(item.id), state: "failed" | "done" = /^(failed|declined)$/.test(word(item.status)) ? "failed" : "done", step = (tool: string, on: unknown): Told[] => [{id,at,kind:"step",tool,about:about(JSON.stringify(on)),state}];
    // A patch can come as a command, and only this names all of its files.
    if (item.type === "FileChange") return step("apply_patch",{path:Object.keys(record(item.changes)).map(path => path.split(/[\\/]/).at(-1)).join(", ")});
    // Outside of a script the call stands there by itself, but its result does not say whether it failed.
    if (!byScript.test(id)) return [{ends:id,failed:state === "failed"}];
    if (item.type === "CommandExecution") return step("exec_command",{command:item.command});
    if (item.type === "ImageView") return step("view_image",{path:item.path});
    if (item.type === "McpToolCall") return step("mcp__" + word(item.server) + "__" + word(item.tool),item.arguments ?? {});
    return word(item.tool) ? step(word(item.tool),item.arguments ?? {}) : [];
}
/** Why a turn ended without an answer. Codex names the cause of most, but not of a connection that broke. */
function whyFailed({message,codex_error_info:info}: Record<string,unknown>): Extract<TalkEntry,{kind: "failed"}>["why"] {
    const [name,{http_status_code:status}] = typeof info === "string" ? [info,{} as Record<string,unknown>] : Object.entries(record(info)).map(([key,value]) => [key,record(value)] as const)[0] ?? ["",{}];
    if (name === "unauthorized" || status === 401) return "login";
    if (name === "model_not_found") return "model";
    if (/limit_exceeded$/.test(name) || status === 429) return "limit";
    return /connection_failed$|stream_disconnected$/.test(name) && !status || /^stream disconnected/.test(word(message)) ? "connection" : "other";
}
/** Codex puts its own instructions into messages of the user, in tags of its own or below a heading. Any other tag is a word of the user. */
const own = [
    /^\s*<(?:environment_context|environments_instructions|user_instructions|skills_instructions|plugins_instructions|recommended_plugins|(?:catalog_)?apps_instructions|user_shell_command|turn_aborted|subagent_notification|agent_message_board_notification|codex_internal_context|goal_context|hook_prompt|realtime_delegation|image_resize_notice|collaboration_mode|model_instructions|model_catalog_change|multi_agent_role|command_sessions|app-context|codex_apps_client_time_context|heartbeat_instructions|realtime_conversation|multi_agent_mode|model_switch|external_[\w.-]+)[\s>]/,
    // Words that a user could write as well count only as a whole.
    /^\s*<(skill|tools|user_action|permissions instructions)>[\s\S]*<\/\1>\s*$/,
    /^\s*# AGENTS\.md instructions[\s\S]*<\/INSTRUCTIONS>\s*$/,
    // Around each picture.
    /^\s*<\/?image(?:\s[^>]*)?>\s*$/,
];
/** One line of a conversation file of Codex. `number`: its place in the file, because these lines have no ID of their own. */
export function codexLine(value: unknown, number: number): Told[] {
    const line = record(value), item = record(line.payload), at = Date.parse(word(line.timestamp)), id = "line:" + number;
    if (!Number.isFinite(at)) return line.type === "response_item" ? [unknown] : [];
    // The model may have written the summary as an answer before. Codex shows that to nobody.
    if (line.type === "compacted") return [{unsaid:word(item.message)},{id,at,kind:"note",what:"summary"}];
    if (line.type === "event_msg" && item.type === "task_complete" && Object.keys(record(item.error)).length) return [{id,at,kind:"failed",why:whyFailed(record(item.error))}];
    if (line.type === "event_msg") return item.type === "turn_aborted" ? [{id,at,kind:"note",what:"stopped"}] : item.type === "item_completed" ? done(record(item.item),at) : [];
    if (line.type !== "response_item") return [];
    if (item.type === "custom_tool_call" && item.name === "exec") return [{id:word(item.call_id),at,kind:"step",tool:"exec",about:"",state:"running"}];
    if (item.type === "function_call" || item.type === "custom_tool_call")
        return [{id:word(item.call_id),at,kind:"step",tool:toolOf(item),about:about(word(item.arguments) || word(item.input)),state:"running"}];
    // What the script did stands in the list by itself. A script that failed may have done nothing else.
    const script = item.type === "custom_tool_call_output" ? /^Script (completed|running|failed)/.exec(word(list(item.output)[0]?.text))?.[1] : undefined;
    if (script) return [{ends:word(item.call_id),failed:script === "failed",...(script === "failed" ? {} : {gone:true as const})}];
    if (item.type === "function_call_output" || item.type === "custom_tool_call_output") return [{ends:word(item.call_id),failed:record(item.output).success === false}];
    if (calls.has(word(item.type))) return [{id:word(item.call_id) || id,at,kind:"step",tool:word(item.type).replace(/_call$/,""),about:about(JSON.stringify(item.action ?? {})),state:"done"}];
    if (item.type !== "message") return quiet.has(word(item.type)) ? [] : [unknown];
    if (!Array.isArray(item.content)) return [unknown];
    const parts = list(item.content), texts = parts.map(p => word(p.text)), files = parts.filter(p => p.type === "input_image").length;
    if (item.role === "assistant") {
        // Around a plan, for the screen of Codex.
        const said = texts.join("\n").replace(/^<\/?proposed_plan>[ \t]*\n?/gm,"");
        return said.trim() ? [{id,at,kind:"answer",text:cut(said,longest.text)}] : [];
    }
    const text = texts.filter(t => !own.some(o => o.test(t))).join("\n").trim(), given = files ? {files} : {}, pieces = piecesOf(text);
    if (item.role !== "user" || !text && !files || pieces?.every(p => p.by === "machine" && p.what === "fixed")) return [];
    // Codex takes conversations over from Claude, with the summaries that Claude wrote for itself.
    if (text.startsWith("This session is being continued from a previous conversation")) return [{id,at,kind:"note",what:"summary"}];
    return [pieces ? {id,at,kind:"wrapped",raw:cut(text,longest.text),...given} : {id,at,kind:"user",text:cut(text,longest.text),...given}];
}
