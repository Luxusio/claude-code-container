/** Lets the real Claude Code and the real Codex use one plugin at the same time. It uses the logins of this computer and a little of their quota.
 *  Needs `npm run build`. Run: node scripts/real-tests/plugin-agents.mjs */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentIdentity, hostUrl } from "../../dist/agent/adapters/launch.js";
import { finalText, nativeArguments } from "../../dist/agent/adapters/native.js";
import { coordinator } from "../../dist/agent/adapters/server.js";
import { createPlugins } from "../../dist/plugin/composition/plugins.js";
import { parsePlugin } from "../../dist/plugin/domain/index.js";

const root = fileURLToPath(new URL("../../packages/extension-sdk/example-plugin", import.meta.url));
const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => join(e.parentPath, e.name)).map(path => ({ path: path.slice(root.length + 1), bytes: readFileSync(path) }));
const data = mkdtempSync(join(tmpdir(), "ccc-plugin-"));
const plugins = createPlugins({ enabled: () => [{ plugin: parsePlugin(files), root }], space: () => "personal", data, report: console.error });
const agents = coordinator(() => () => undefined, undefined, undefined, {
    plugin: (name, session, ...request) => plugins.answer(name, { session, project: "test" }, ...request),
});
await new Promise(done => agents.server.listen(0, "127.0.0.1", done));
const { port } = agents.server.address();

/** Asks one CLI, started with the arguments that CCC itself uses. */
async function ask(provider, prompt, extra) {
    const { id, key } = agents.open(provider);
    const [program, ...args] = nativeArguments(provider, hostUrl(port), undefined, { text: prompt, mode: "job" }, [], plugins.names("test"));
    const text = args.pop();
    const child = spawn(program, [...args.slice(0, provider === "codex" ? 1 : 0), ...extra, ...args.slice(provider === "codex" ? 1 : 0), text],
        { cwd: process.cwd(), env: { ...process.env, ...agentIdentity(key, hostUrl(port)) }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { errors += chunk; });
    const code = await new Promise(done => child.on("close", done));
    const answer = finalText(provider, output);
    assert.ok(answer, `${provider} ended with ${code}: ${errors.slice(-1500)}${output.slice(-1500)}`);
    console.log(`${provider}: ${answer.replaceAll("\n", " ").slice(0, 300)}`);
    return id;
}
const claude = ["--model", "haiku", "--allowedTools", "mcp__notes"];
const codex = ["--skip-git-repo-check", "--sandbox", "read-only", "-c", 'mcp_servers.notes.default_tools_approval_mode="approve"'];
const saved = () => JSON.parse(readFileSync(join(data, "personal", "notes", "notes.json"), "utf8"));
try {
    const save = word => `Call the tool notes_add of the MCP server "notes" once with the text ${word}. Then answer with the word done.`;
    const [a, b] = await Promise.all([ask("claude", save("FROM-CLAUDE"), claude), ask("codex", save("FROM-CODEX"), codex)]);
    assert.deepEqual(saved().map(n => [n.text, n.by]).sort(), [["FROM-CLAUDE", a], ["FROM-CODEX", b]]);
    const read = 'Call the tool notes_list of the MCP server "notes" once. Answer only with the number in "server" and all note texts.';
    await ask("claude", read, claude);
    await ask("codex", read, codex);
    console.log("PASS both CLIs wrote to one server, and CCC named the right session for each note");
} finally {
    await plugins.stop();
    agents.shutdown();
    rmSync(data, { recursive: true, force: true });
}
