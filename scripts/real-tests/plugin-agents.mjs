/** Lets the real Claude Code and the real Codex use one plugin at the same time. It uses the logins of this computer and a little of their quota.
 *  Needs `npm run build`. Run: node scripts/real-tests/plugin-agents.mjs [image tool-volume]
 *  With a CCC image, both run in a container of their own that is removed afterwards, with the logins of the default CCC profile. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentIdentity, guestUrl, hostUrl } from "../../dist/agent/adapters/launch.js";
import { finalText, nativeArguments } from "../../dist/agent/adapters/native.js";
import { coordinator } from "../../dist/agent/adapters/server.js";
import { createPlugins } from "../../dist/plugin/composition/plugins.js";
import { parsePlugin } from "../../dist/plugin/domain/index.js";

const [image, tools] = process.argv.slice(2);
/** The CLIs that CCC keeps in its tool volume. The volume is read only here. */
const start = `share=/home/ccc/.local/share/mise; mkdir -p /tmp/bin; ln -s "$(ls -d $share/.claude-data/versions/* | sort -V | tail -1)" /tmp/bin/claude
for bin in $share/installs/node/*/bin; do [ -e "$bin/codex" ] && PATH="$bin:$PATH"; done; PATH="/tmp/bin:$PATH" exec "$@"`;
const root = fileURLToPath(new URL("../../packages/extension-sdk/example-plugin", import.meta.url));
const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => join(e.parentPath, e.name)).map(path => ({ path: path.slice(root.length + 1), bytes: readFileSync(path) }));
const data = mkdtempSync(join(tmpdir(), "ccc-plugin-"));
const plugins = createPlugins({ enabled: () => [{ plugin: parsePlugin(files), root, revision: "test" }], space: () => "personal", data: () => data, report: console.error });
const agents = coordinator(() => () => undefined, undefined, undefined, {
    plugins: { names: () => plugins.names("test"), answer: (name, session, ...request) => plugins.answer(name, { session, project: "test" }, ...request) },
});
await new Promise(done => agents.server.listen(0, "127.0.0.1", done));
const { port } = agents.server.address(), url = image ? guestUrl(port) : hostUrl(port);

function inContainer(command, identity) {
    const profile = join(homedir(), ".ccc/profiles/default");
    return ["docker", "run", "--rm", "--network", "host", "--add-host", "host.docker.internal:host-gateway", "-v", join(profile, "claude") + ":/home/ccc/.claude",
        "-v", join(profile, "claude.json") + ":/home/ccc/.claude.json", "-v", join(profile, "codex") + ":/home/ccc/.codex",
        ...Object.keys(identity).flatMap(name => ["-e", name]), "-v", tools + ":/home/ccc/.local/share/mise:ro",
        "--entrypoint", "bash", image, "-lc", start, "ccc", ...command];
}
/** Asks one CLI, started with the arguments that CCC itself uses. */
async function ask(provider, prompt, extra) {
    const { id, key } = agents.open(provider);
    const [program, ...args] = nativeArguments(provider, url, undefined, { text: prompt, mode: "job" }, [], plugins.names("test"));
    // `codex exec` takes its options after the subcommand.
    const command = [program, ...args.splice(0, provider === "codex" ? 1 : 0), ...extra, ...args], identity = agentIdentity(key, url);
    const [file, ...rest] = image ? inContainer(command, identity) : command;
    const child = spawn(file, rest, { env: { ...process.env, ...identity }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", errors = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { errors += chunk; });
    const code = await new Promise(done => child.on("close", done));
    const answer = finalText(provider, output);
    assert.ok(answer, `${provider} ended with ${code}: ${errors.slice(-1500)}${output.slice(-1500)}`);
    console.log(`${provider}: ${answer.replaceAll("\n", " ").slice(0, 300)}`);
    return id;
}
const claude = ["--no-session-persistence", "--model", "haiku", "--allowedTools", "mcp__notes"];
const codex = ["--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "-c", 'mcp_servers.notes.default_tools_approval_mode="approve"'];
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
