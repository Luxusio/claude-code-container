import { cut, list, longest, record, word, unknown, type Told } from "./entry.js";
import { spoken } from "./files.js";
import { piecesOf } from "./wrapped.js";

function about(input: string) {
    let given: Record<string,unknown> = {};
    try { given = record(JSON.parse(input)); } catch { /* a free text */ }
    const command = given.command ?? given.cmd, first = Array.isArray(command) ? command.at(-1) : command;
    const patch = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m.exec(input)?.[1];
    return cut((patch ?? (word(first) || word(given.path) || word(given.query) || word(given.title) || word(given.thread) || (Object.keys(given).length ? "" : input))).trim().split("\n")[0],longest.about);
}
/** What Codex keeps for itself or says a second time. */
const quiet = new Set(["reasoning","agent_message","configuration_update","additional_tools","ghost_snapshot","compaction","context_compaction","tool_search_output"]);
const calls = new Set(["function_call","custom_tool_call","local_shell_call","web_search_call","tool_search_call","image_generation_call"]);
/** Codex calls its tools from a script, which stands in the file as one call of `exec`. What the script did follows as items with IDs like this. */
const byScript = /^exec-/;
function done(item: Record<string,unknown>, at: number): Told[] {
    const id = word(item.id), state = item.status === "declined" ? "refused" : item.status === "failed" ? "failed" : "done", step = (tool: string, on: unknown): Told[] => [{id,at,kind:"step",tool,about:about(JSON.stringify(on)),state}];
    // Without a script the step stands there as a call, whose output says nothing of a failure.
    if (!byScript.test(id)) return state === "done" ? [] : [{ends:id,failed:true,...(state === "refused" ? {refused:true as const} : {})}];
    if (item.type === "CommandExecution") return step("exec_command",{command:item.command});
    if (item.type === "FileChange") return step("apply_patch",{path:Object.keys(record(item.changes)).map(path => path.split(/[\\/]/).at(-1)).join(", ")});
    if (item.type === "ImageView") return step("view_image",{path:item.path});
    if (item.type === "McpToolCall") return step("mcp__" + word(item.server) + "__" + word(item.tool),item.arguments ?? {});
    return word(item.tool) ? step(word(item.tool),item.arguments ?? {}) : [];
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
/** A tool of an MCP server stands there without it. */
const nameOf = ({name,namespace}: Record<string,unknown>) => (word(namespace).startsWith("mcp__") ? word(namespace) + "__" : "") + word(name);
/** One line of a conversation file of Codex. `number`: its place in the file, because these lines have no ID of their own. */
export function codexLine(value: unknown, number: number): Told[] {
    const line = record(value), item = record(line.payload), at = Date.parse(word(line.timestamp)), id = "line:" + number;
    if (!Number.isFinite(at)) return line.type === "response_item" ? [unknown] : [];
    if (line.type === "compacted") return [{id,at,kind:"note",what:"summary"}];
    if (line.type === "event_msg") return item.type === "turn_aborted" ? [{id,at,kind:"note",what:"stopped"}] : item.type === "item_completed" ? done(record(item.item),at) : [];
    if (line.type !== "response_item") return [];
    if (item.type === "custom_tool_call" && item.name === "exec") return [{id:word(item.call_id),at,kind:"step",tool:"exec",about:"",state:"running"}];
    if (item.type === "function_call" || item.type === "custom_tool_call")
        return [{id:word(item.call_id),at,kind:"step",tool:nameOf(item),about:about(word(item.arguments) || word(item.input)),state:"running"}];
    // What the script did stands in the list by itself. A script that failed may have done nothing else.
    const script = item.type === "custom_tool_call_output" ? /^Script (completed|running|failed)/.exec(word(list(item.output)[0]?.text))?.[1] : undefined;
    if (script) return [{ends:word(item.call_id),failed:script === "failed",...(script === "failed" ? {} : {gone:true as const})}];
    if (item.type === "function_call_output" || item.type === "custom_tool_call_output") return [{ends:word(item.call_id),failed:record(item.output).success === false}];
    if (calls.has(word(item.type))) return [{id:word(item.call_id) || id,at,kind:"step",tool:word(item.type).replace(/_call$/,""),about:about(JSON.stringify(item.action ?? {})),state:"done"}];
    if (item.type !== "message") return quiet.has(word(item.type)) ? [] : [unknown];
    if (!Array.isArray(item.content)) return [unknown];
    const parts = list(item.content), texts = parts.map(p => word(p.text)), files = parts.filter(p => p.type === "input_image").length;
    if (item.role === "assistant") return texts.join("").trim() ? [{id,at,kind:"answer",text:cut(texts.join("\n"),longest.text)}] : [];
    const text = spoken(texts.filter(t => !own.some(o => o.test(t))).join("\n")), given = files ? {files} : {}, pieces = piecesOf(text);
    if (item.role !== "user" || !text && !files || pieces?.every(p => p.by === "machine" && p.what === "fixed")) return [];
    // Codex takes conversations over from Claude, with the summaries that Claude wrote for itself.
    if (text.startsWith("This session is being continued from a previous conversation")) return [{id,at,kind:"note",what:"summary"}];
    return [pieces ? {id,at,kind:"wrapped",raw:cut(text,longest.text),...given} : {id,at,kind:"user",text:cut(text,longest.text),...given}];
}
