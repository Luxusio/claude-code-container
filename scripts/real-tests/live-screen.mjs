// Live screens in a container of its own: a browser on the X display, and the browser of the agent's real DevTools server.
//   npm run build && node scripts/real-tests/live-screen.mjs [image]
// It starts and removes its own container. The DevTools server is fetched with npx, as in every CCC container.
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createNativeMcpConfigPorts } from "../../dist/mcp/adapters/mcp-forward.js";
import { readLiveMessages } from "../../packages/device-lab/providers/contracts/live-wire.mjs";

const name = `ccc-live-test-${process.pid}`, folder = mkdtempSync(join(tmpdir(), "ccc-live-"));
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" });
const pause = ms => new Promise(done => setTimeout(done, ms));
const entry = "/opt/ccc/dist/packages/device-lab/live-test/live-entry.mjs";
const page = `<title>live test</title><body style="margin:0;height:3000px">
<button id=count aria-label="Count" style="position:absolute;left:100px;top:200px;width:300px;height:100px">0</button>
<button id=ask style="position:absolute;left:450px;top:200px;width:200px;height:100px">ask</button>
<input id=text style="position:absolute;left:100px;top:320px;width:500px;height:50px">
<div id=box style="position:absolute;left:100px;top:400px;width:80px;height:80px;background:teal"></div>
<script>
let held = false;
const say = () => { document.title = JSON.stringify([count.textContent, text.value, box.style.left, ask.textContent, scrollY > 0]); };
count.onclick = () => { count.textContent = +count.textContent + 1; say(); };
ask.onclick = () => { ask.textContent = confirm("정말 지울까요?"); say(); };
text.oninput = say; onscroll = say;
box.onmousedown = () => { held = true; }; onmouseup = () => { held = false; };
onmousemove = event => { if (held) { box.style.left = event.clientX - 40 + "px"; say(); } };
</script>`;

function watch(id) {
    const child = spawn("docker", ["exec", "-i", name, "node", entry, id], { stdio: ["pipe", "pipe", "inherit"] });
    const events = [], waiting = [];
    let frames = 0;
    const send = request => child.stdin.write(JSON.stringify(request) + "\n");
    child.stdout.on("data", readLiveMessages(({ event, frame }) => {
        if (event) events.push(event);
        else { frames++; send({ type: "shown", frame: frame.frame }); waiting.splice(0).forEach(done => done()); }
    }));
    const next = () => Promise.race([new Promise(done => waiting.push(done)), pause(5000).then(() => { throw new Error("no picture came"); })]);
    const click = (x, y) => { send({ type: "press", x, y, button: "left" }); send({ type: "release", x, y, button: "left" }); };
    return { send, next, click, events, frames: () => frames, async close() { const ended = new Promise(done => child.on("exit", done)); child.stdin.end(); assert.equal(await ended, 0); } };
}

/** @param {number} top where the page begins in the picture */
async function use(screen, top, titleOf) {
    const live = watch(screen);
    await live.next();
    await pause(500);
    const times = [];
    for (let turn = 0; turn < 30; turn++) {
        const at = performance.now(), changed = live.next();
        live.click(250, top + 250);
        await changed;
        times.push(performance.now() - at);
        await pause(100);
    }
    times.sort((a, b) => a - b);
    live.click(300, top + 345);
    live.send({ type: "text", text: "hello 안녕" });
    live.send({ type: "press", x: 140, y: top + 440, button: "left" });
    const before = live.frames();
    for (let step = 1; step <= 60; step++) { live.send({ type: "move", x: 140 + step * 5, y: top + 440 }); await pause(16); }
    live.send({ type: "release", x: 440, y: top + 440, button: "left" });
    await pause(300);
    const drag = live.frames() - before;
    live.send({ type: "wheel", x: 800, y: top + 450, dx: 0, dy: 2 });
    await pause(500);
    const [count, text, left, , scrolled] = JSON.parse(titleOf());
    assert.deepEqual([count, text, left, scrolled], ["30", "hello 안녕", "400px", true]);
    console.log(`${screen.split(":")[0]}: click to changed picture ${times[15].toFixed(0)} ms in the middle, ${times[28].toFixed(0)} ms for the 29th of 30. ${drag} pictures for 60 steps of a drag.`);
    return live;
}

try {
    docker("run", "-d", "--rm", "--init", "--name", name, "-e", "CCC_LIVE_WEB=1", process.argv[2] ?? "ccc:latest", "sleep", "900");
    docker("cp", fileURLToPath(new URL("../../packages/device-lab/providers", import.meta.url)), `${name}:/opt/ccc/dist/packages/device-lab/live-test`);
    writeFileSync(join(folder, "page.html"), page);
    docker("cp", join(folder, "page.html"), `${name}:/tmp/page.html`);
    const list = () => JSON.parse(docker("exec", name, "node", entry, "list"));
    assert.deepEqual(list(), []);

    docker("exec", "-d", name, "Xvfb", ":99", "-screen", "0", "1024x768x24", "-nolisten", "tcp");
    await pause(1500);
    // Without an app there is nothing to look at.
    assert.deepEqual(list(), []);
    docker("exec", "-d", "-e", "DISPLAY=:99", name, "chromium", "--no-sandbox", "--test-type", "--no-first-run", "--user-data-dir=/tmp/x11", "--window-position=0,0", "--window-size=1024,768", "--app=file:///tmp/page.html");
    await pause(5000);
    assert.deepEqual(list().map(screen => [screen.id, !!screen.title]), [["x11", true]]);
    // Chrome for Testing shows a bar of 56 pixels above the page.
    await (await use("x11", 56, () => docker("exec", "-e", "DISPLAY=:99", name, "sh", "-c", "xdotool search --name '^\\[' getwindowname"))).close();

    // The agent passes no variables on, as Codex does. Only a parent of the DevTools server knows the session.
    const { command, args } = createNativeMcpConfigPorts().createManagedMcpServers().chromeDevtools, path = docker("exec", name, "printenv", "PATH").trim();
    const client = new Client({ name: "live-test", version: "1" }, { capabilities: {} });
    await client.connect(new StdioClientTransport({ command: "docker", stderr: "ignore", args: ["exec", "-i", "-e", "CCC_TERMINAL_SESSION=session-1", name, "sh", "-c", '"$@"; :', "sh", "env", "-i", `PATH=${path}`, "HOME=/home/ccc", command, ...args] }));
    const opened = await client.callTool({ name: "new_page", arguments: { url: "file:///tmp/page.html" } }, undefined, { timeout: 60_000 });
    const pageId = Number(/^(\d+): .*file:\/\/\/tmp\/page\.html/m.exec(opened.content[0].text)?.[1]);
    assert(pageId, opened.content[0].text);
    const mine = () => list().find(screen => screen.kind === "web" && screen.address === "file:///tmp/page.html");
    assert.equal(mine().session, "session-1");
    const live = await use(mine().id, 0, () => mine().title);
    live.send({ type: "wheel", x: 800, y: 450, dx: 0, dy: -5 });
    live.send({ type: "inspect", id: 1, x: 250, y: 250 });
    await pause(500);
    live.click(550, 250);
    await pause(500);
    live.send({ type: "answer", accept: true, text: "" });
    await pause(500);
    assert.deepEqual(live.events.find(event => event.type === "spot").spot, { role: "button", name: "Count", address: "file:///tmp/page.html" });
    assert.deepEqual(live.events.find(event => event.type === "question").question, { kind: "confirm", message: "정말 지울까요?", value: "" });
    assert.equal(JSON.parse(mine().title)[3], "true");
    // The agent sees what the person did, because it is the same page.
    const seen = await client.callTool({ name: "take_snapshot", arguments: { pageId } }, undefined, { timeout: 60_000 });
    assert.match(JSON.stringify(seen.content), /hello 안녕/);
    await live.close();
    await client.close();
    console.log("The agent and the viewer used the same page.");
} finally {
    docker("rm", "-f", name);
    rmSync(folder, { recursive: true, force: true });
}
