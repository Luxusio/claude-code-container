import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createWebLiveSource, listWebScreens } from "../../packages/device-lab/providers/display/web-live.mjs";
import { createX11LiveSource } from "../../packages/device-lab/providers/display/x11-live.mjs";

// A real Chromium, and a real X server for it. Nothing is simulated here.
const chromium = [process.env.CHROME_BIN, "/usr/bin/chromium", "/usr/bin/google-chrome"].find(path => path && existsSync(path));
const available = process.platform === "linux" && Boolean(chromium), withDisplay = available
    && ["/usr/bin/Xvfb", "/usr/bin/setxkbmap"].every(path => existsSync(path));
const page = (body: string) => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><body style="margin:0;font:20px monospace">${body}`)}`;
const signals = () => ({ changed: vi.fn(), asks: vi.fn(), ended: vi.fn() });

async function freePort() {
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    await new Promise(done => server.close(done));
    return port;
}

describe.skipIf(!available)("the live screens of a real browser", () => {
    const folder = mkdtempSync(join(tmpdir(), "ccc-live-")), children: ChildProcess[] = [], sources: { stop(): Promise<void> }[] = [];
    let port: number, display = "";
    const targets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Promise<{ id: string; webSocketDebuggerUrl: string }[]>;
    /** Like the agent that uses the page. */
    async function agent(address: string) {
        const socket = new WebSocket(address), answers = new Map<number, (value: any) => void>();
        await new Promise(resolve => socket.addEventListener("open", resolve, { once: true }));
        socket.addEventListener("message", ({ data }) => { const { id, result } = JSON.parse(String(data)); answers.get(id)?.(result); });
        let last = 0;
        const send = (method: string, params = {}) => new Promise<any>(resolve => { answers.set(++last, resolve); socket.send(JSON.stringify({ id: last, method, params })); });
        return { send, run: async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true })).result?.value };
    }
    async function open(body: string) {
        const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${page(body)}`, { method: "PUT" })).json() as { id: string; webSocketDebuggerUrl: string };
        const user = await agent(target.webSocketDebuggerUrl);
        await vi.waitFor(async () => expect(await user.run("document.readyState")).toBe("complete"));
        return { id: target.id, ...user };
    }
    async function watch(id: string) {
        const source = createWebLiveSource(port, id), seen = signals();
        sources.push(source);
        return { source, seen, screen: await source.start(seen) };
    }

    beforeAll(async () => {
        port = await freePort();
        if (withDisplay) {
            const server = spawn("/usr/bin/Xvfb", ["-displayfd", "1", "-screen", "0", "800x600x24", "-nolisten", "tcp"], { stdio: ["ignore", "pipe", "ignore"] });
            children.push(server);
            display = `:${String(await new Promise(resolve => server.stdout.once("data", resolve))).trim()}`;
        }
        children.push(spawn(chromium!, [...withDisplay ? [] : ["--headless=new"], "--no-sandbox", "--no-first-run", "--disable-background-networking", "--disable-component-update", "--disable-gpu", "--window-size=700,500", "--window-position=0,0",
            `--remote-debugging-port=${port}`, `--user-data-dir=${folder}`, "about:blank"], { stdio: "ignore", env: { ...process.env, ...display && { DISPLAY: display } } }));
        await vi.waitFor(async () => expect((await targets()).length).toBeGreaterThan(0), { timeout: 20_000, interval: 200 });
    }, 40_000);
    afterEach(async () => { for (const source of sources.splice(0)) await source.stop(); });
    afterAll(async () => {
        for (const child of children.reverse()) {
            const ended = new Promise(resolve => child.once("exit", resolve));
            child.kill();
            await ended;
        }
        rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });

    it("lists the pages of a browser with a fixed port", async () => {
        const { id } = await open("list");
        expect((await listWebScreens()).map(screen => screen.id)).toContain(`web:${port}:${id}`);
    });

    it("opens a page that already asks something", async () => {
        const { id, run } = await open("question");
        // Before that the browser has nothing to show.
        await run("new Promise(drawn => requestAnimationFrame(() => requestAnimationFrame(() => drawn())))");
        const answer = run("confirm('sure?')");
        await new Promise(resolve => setTimeout(resolve, 500));
        const { screen, source } = await watch(id);
        expect(screen.width).toBeGreaterThan(0);
        expect(await source.capture()).toMatchObject({ mime: "image/jpeg" });
        const closer = await agent((await targets()).find(target => target.id === id)!.webSocketDebuggerUrl);
        void closer.send("Page.close");
        void answer;
    });

    it("says that a page has drawn nothing when it asked before", async () => {
        const { id } = await (await fetch(`http://127.0.0.1:${port}/json/new?${page("<script>alert('first')</script>")}`, { method: "PUT" })).json() as { id: string };
        await new Promise(resolve => setTimeout(resolve, 500));
        const source = createWebLiveSource(port, id), seen = signals();
        sources.push(source);
        await expect(source.start(seen)).rejects.toThrow("web-picture-missing");
        expect(seen.ended).toHaveBeenCalledWith("page-undrawn");
        await (await agent((await targets()).find(target => target.id === id)!.webSocketDebuggerUrl)).send("Page.close");
    }, 30_000);

    it("selects text while the button is held down", async () => {
        const { id, run } = await open("<p style='margin:20px'>some words to select</p>"), { source } = await watch(id);
        await source.input({ type: "press", x: 25, y: 32, button: "left" });
        for (const x of [60, 100, 160]) await source.input({ type: "move", x, y: 32 });
        await source.input({ type: "release", x: 160, y: 32, button: "left" });
        expect(String(await run("getSelection().toString()")).length).toBeGreaterThan(5);
    });

    it("names what is shown at a place of a scrolled page", async () => {
        const { id, run } = await open("<button style='display:block;height:100px;width:200px'>top</button><div style='height:3000px'></div>"
            + "<button style='display:block;height:100px;width:200px'>bottom</button><div style='height:3000px'></div>");
        await run("scrollTo(0, 3100)");
        const { source } = await watch(id);
        expect(await source.inspect(50, 50)).toMatchObject({ role: "button", name: "bottom" });
    });

    it.skipIf(!withDisplay)("types what the person typed on a display with another keyboard layout", async () => {
        const { run, send } = await open("<textarea autofocus style='width:600px;height:300px'></textarea>");
        await send("Page.bringToFront");
        await new Promise((resolve, reject) => spawn("/usr/bin/setxkbmap", ["de"], { env: { ...process.env, DISPLAY: display } }).once("exit", code => code ? reject(new Error(`setxkbmap ${code}`)) : resolve(undefined)));
        const source = createX11LiveSource(display);
        sources.push(source);
        await source.start(signals());
        const [x, y] = await run("[screenX + (outerWidth - innerWidth) / 2 + 100, screenY + outerHeight - innerHeight + 100]");
        for (const type of ["press", "release"]) await source.input({ type, x: Math.round(x), y: Math.round(y), button: "left" });
        const key = async (name: string) => { for (const down of [true, false]) await source.input({ type: "key", key: name, down }); };
        for (const name of ["a", "/", "z", "-", "é", "가"]) await key(name);
        await source.input({ type: "key", key: "Shift", down: true });
        for (const name of ["A", "?", "@", "\""]) await key(name);
        await source.input({ type: "key", key: "Shift", down: false });
        await key("b");
        await source.input({ type: "key", key: "Control", down: true });
        await source.input({ type: "text", text: "긴 글, 한 번에?\n" });
        await source.input({ type: "key", key: "Control", down: false });
        await vi.waitFor(async () => expect(await run("document.querySelector('textarea').value")).toBe("a/z-é가A?@\"b긴 글, 한 번에?\n"), { timeout: 5_000 });
        // A shortcut works by its key.
        await source.input({ type: "key", key: "Control", down: true });
        await key("a");
        await source.input({ type: "key", key: "Control", down: false });
        await key("Delete");
        await vi.waitFor(async () => expect(await run("document.querySelector('textarea').value")).toBe(""), { timeout: 5_000 });
    }, 30_000);
});
