// A complete MCP server without dependencies, so that the example runs wherever Node.js does.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const file = join(process.env.PLUGIN_DATA, "notes.json");
const read = () => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
function write(notes) {
    writeFileSync(file + ".new", JSON.stringify(notes));
    renameSync(file + ".new", file);
}
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const tools = {
    notes_add: {
        description: "Save one note.",
        inputSchema: object({ text: { type: "string", maxLength: 1000 } }, ["text"]),
        // CCC says who calls. Other clients do not, so it can be missing.
        run({ text }, meta) {
            const note = { id: randomUUID(), text, by: meta?.["io.github.luxusio.ccc/caller"]?.session };
            write([...read(), note]);
            return note;
        },
    },
    notes_list: {
        description: "Read all notes.",
        inputSchema: object({}),
        annotations: { readOnlyHint: true },
        run: () => ({ server: process.pid, notes: read() }),
    },
    notes_clear: {
        description: "Remove all notes. Only the view offers it.",
        inputSchema: object({}),
        _meta: { ui: { visibility: ["app"] } },
        run() { write([]); return {}; },
    },
    notes_sessions: { description: "CCC reports the sessions.", inputSchema: object({}), run: () => ({}) },
};

const methods = {
    initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "notes", version: "0.1.0" } }),
    ping: () => ({}),
    "tools/list": () => ({ tools: Object.entries(tools).map(([name, { run: _run, ...tool }]) => ({ name, ...tool })) }),
    "tools/call"({ name, arguments: input = {}, _meta }) {
        if (!tools[name]) throw new Error("Unknown tool: " + name);
        return { content: [{ type: "text", text: JSON.stringify(tools[name].run(input, _meta)) }] };
    },
};
for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    let answer;
    try {
        if (!methods[method]) throw Object.assign(new Error("Method not found"), { code: -32601 });
        answer = { result: methods[method](params ?? {}) };
    } catch (error) { answer = { error: { code: error.code ?? -32603, message: error.message } }; }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...answer }) + "\n");
}
