// A complete MCP server without dependencies, so that the example runs wherever Node.js does.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const file = join(process.env.PLUGIN_DATA, "notes.json");
/** A setting of plugin.json. Outside of CCC nobody sets it. */
const limit = Number(process.env.NOTES_LIMIT) || 200;
const board = { uri: "ui://notes/board", mimeType: "text/html;profile=mcp-app" }, state = "notes://all";
/** `revision` counts the changes, so that nobody overwrites what they have not seen. */
const read = () => {
    const saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
    // Version 0.1 saved the list alone.
    return Array.isArray(saved) ? { revision: 0, notes: saved } : saved;
};
let isFollowed = false;
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
function write(notes) {
    writeFileSync(file + ".new", JSON.stringify({ revision: read().revision + 1, notes }));
    renameSync(file + ".new", file);
    if (isFollowed) send({ method: "notifications/resources/updated", params: { uri: state } });
}
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const tools = {
    notes_add: {
        description: "Save one note.",
        inputSchema: object({ text: { type: "string", maxLength: 1000 } }, ["text"]),
        // CCC says who calls. Other clients do not, so it can be missing.
        run({ text }, meta) {
            const note = { id: randomUUID(), text, by: meta?.["io.github.luxusio.ccc/caller"]?.session };
            write([...read().notes, note].slice(-limit));
            return note;
        },
    },
    notes_list: {
        description: "Read all notes.",
        inputSchema: object({}),
        annotations: { readOnlyHint: true },
        run: () => ({ server: process.pid, ...read() }),
    },
    notes_open: {
        description: "Show the notes.",
        inputSchema: object({}),
        annotations: { readOnlyHint: true },
        _meta: { ui: { resourceUri: board.uri } },
        run: () => read(),
    },
    notes_clear: {
        description: "Remove all notes. Only the view offers it.",
        inputSchema: object({ revision: { type: "integer" } }, ["revision"]),
        _meta: { ui: { visibility: ["app"] } },
        run({ revision }) {
            if (revision !== read().revision) throw new Error("다른 곳에서 메모가 바뀌었습니다. 새 목록을 확인하세요.");
            write([]);
            return read();
        },
    },
    notes_sessions: { description: "CCC reports the sessions.", inputSchema: object({}), run: () => ({}) },
};

const methods = {
    initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {}, resources: { subscribe: true } }, serverInfo: { name: "notes", version: "1.0.0" } }),
    ping: () => ({}),
    "tools/list": () => ({ tools: Object.entries(tools).map(([name, { run: _run, ...tool }]) => ({ name, ...tool })) }),
    "tools/call"({ name, arguments: input = {}, _meta }) {
        if (!tools[name]) throw new Error("Unknown tool: " + name);
        try { return { content: [{ type: "text", text: JSON.stringify(tools[name].run(input, _meta)) }] }; }
        catch (error) { return { isError: true, content: [{ type: "text", text: error.message }] }; }
    },
    "resources/list": () => ({ resources: [{ ...board, name: "board" }, { uri: state, name: "notes", mimeType: "application/json" }] }),
    "resources/read"({ uri }) {
        if (uri === board.uri) return { contents: [{ ...board, text: readFileSync(new URL("./board.html", import.meta.url), "utf8") }] };
        if (uri === state) return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(read()) }] };
        throw new Error("Unknown resource: " + uri);
    },
    "resources/subscribe"({ uri }) { isFollowed ||= uri === state; return {}; },
    "resources/unsubscribe"({ uri }) { if (uri === state) isFollowed = false; return {}; },
};
for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    let answer;
    try {
        if (!methods[method]) throw Object.assign(new Error("Method not found"), { code: -32601 });
        answer = { result: methods[method](params ?? {}) };
    } catch (error) { answer = { error: { code: error.code ?? -32603, message: error.message } }; }
    send({ id, ...answer });
}
