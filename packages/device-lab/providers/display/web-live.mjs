// A page in a browser that the agent uses. The viewer joins the same browser over its DevTools
// address, so person and agent see the same page and nothing is opened a second time.
import { readdir, readFile, readlink } from "fs/promises";

const ANSWER_MS = 15_000, OPEN_MS = 3000, DOUBLE_CLICK_MS = 500, DOUBLE_CLICK_DISTANCE = 4, WHEEL_STEP = 100;
const BUTTON_BITS = { left: 1, right: 2, middle: 4 };
const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
// Codes that a page reads as keyCode, for names of KeyboardEvent.key.
const KEY_CODES = {
    Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18, Pause: 19, CapsLock: 20, Escape: 27, " ": 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
    ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PrintScreen: 44, Insert: 45, Delete: 46, Meta: 91, ContextMenu: 93, NumLock: 144, ScrollLock: 145,
    ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, 112 + index])),
};
const TARGET = /^[A-Za-z0-9-]{1,64}$/;

function keyEvent(key, modifiers) {
    const letter = [...key].length === 1, latin = /^[a-z0-9]$/i.test(key), plain = !(modifiers & (MODIFIERS.Alt | MODIFIERS.Control | MODIFIERS.Meta));
    if (!letter && !Object.hasOwn(KEY_CODES, key)) return null;
    return {
        key, modifiers, windowsVirtualKeyCode: KEY_CODES[key] ?? (latin ? key.toUpperCase().charCodeAt(0) : 0),
        code: key === " " ? "Space" : latin ? (/\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`) : letter ? "" : key,
        text: plain ? (key === "Enter" ? "\r" : letter ? key : undefined) : undefined,
    };
}

async function connect(address, onEvent, onClose) {
    const socket = new WebSocket(address), waiting = new Map();
    let last = 0;
    const close = () => {
        for (const { reject } of waiting.values()) reject(new Error("web-page-closed"));
        waiting.clear();
        onClose();
    };
    const opening = Promise.withResolvers();
    socket.addEventListener("open", opening.resolve, { once: true });
    socket.addEventListener("error", () => opening.reject(new Error("web-browser-unavailable")), { once: true });
    const timer = setTimeout(() => { opening.reject(new Error("web-browser-silent")); socket.close(); }, OPEN_MS);
    try { await opening.promise; } finally { clearTimeout(timer); }
    socket.addEventListener("close", close);
    socket.addEventListener("message", ({ data }) => {
        const message = JSON.parse(String(data));
        if (message.id === undefined) { onEvent(message.method, message.params); return; }
        const answer = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) answer?.reject(new Error(message.error.message)); else answer?.resolve(message.result);
    });
    return {
        /** @param {string} method @param {object} [params] @param {boolean} [limited] whether an answer has to come soon */
        send(method, params = {}, limited = true) {
            const id = ++last, { promise, resolve, reject } = Promise.withResolvers();
            if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("web-page-closed"));
            const timer = limited ? setTimeout(() => { waiting.delete(id); reject(new Error("web-browser-silent")); }, ANSWER_MS) : undefined;
            const settle = done => value => { clearTimeout(timer); done(value); };
            waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
            socket.send(JSON.stringify({ id, method, params }));
            return promise;
        },
        close() { socket.close(); },
    };
}

/** @param {number} port the DevTools port on this computer @param {string} page the ID of a page there */
export function createWebLiveSource(port, page) {
    let client, latest = null, modifiers = 0, buttons = 0, click = { at: 0, x: 0, y: 0, button: "", count: 0 };
    /** Resolves when the page asks something. An input that causes a question is not answered before the question is. */
    let asked = Promise.withResolvers(), asking = false;
    const mouse = (type, input, more) => client.send("Input.dispatchMouseEvent", { type, x: input.x, y: input.y, modifiers, buttons, ...more });
    async function perform(input) {
        if (input.type === "text") return client.send("Input.insertText", { text: input.text });
        if (input.type === "key") {
            const bit = MODIFIERS[input.key] ?? 0;
            modifiers = input.down ? modifiers | bit : modifiers & ~bit;
            const event = keyEvent(input.key, modifiers);
            if (!event) throw new Error("web-key-unknown");
            const { text, ...rest } = event;
            return client.send("Input.dispatchKeyEvent", input.down ? { type: text ? "keyDown" : "rawKeyDown", ...rest, ...text && { text } } : { type: "keyUp", ...rest });
        }
        if (input.type === "wheel") return mouse("mouseWheel", input, { deltaX: input.dx * WHEEL_STEP, deltaY: input.dy * WHEEL_STEP });
        // Without the button that is held down, the page selects and drags nothing.
        if (input.type === "move") return mouse("mouseMoved", input, { button: Object.keys(BUTTON_BITS).find(name => buttons & BUTTON_BITS[name]) ?? "none" });
        if (input.type === "press") {
            const now = performance.now(), again = click.button === input.button && now - click.at < DOUBLE_CLICK_MS
                && Math.hypot(click.x - input.x, click.y - input.y) <= DOUBLE_CLICK_DISTANCE;
            click = { at: now, x: input.x, y: input.y, button: input.button, count: again ? click.count + 1 : 1 };
            buttons |= BUTTON_BITS[input.button];
        } else buttons &= ~BUTTON_BITS[input.button];
        return mouse(input.type === "press" ? "mousePressed" : "mouseReleased", input, { button: input.button, clickCount: click.count });
    }
    return {
        kind: "web",
        async start(signals) {
            const first = Promise.withResolvers();
            client = await connect(`ws://127.0.0.1:${port}/devtools/page/${page}`, (method, params) => {
                if (method === "Page.screencastFrame") {
                    const { deviceWidth, deviceHeight } = params.metadata;
                    latest = { session: params.sessionId, data: params.data, screen: { width: Math.round(deviceWidth), height: Math.round(deviceHeight) } };
                    first.resolve(latest.screen);
                    signals.changed();
                } else if (method === "Page.javascriptDialogOpening") {
                    asking = true;
                    signals.asks({ kind: params.type, message: params.message, value: params.defaultPrompt ?? "" });
                    asked.resolve();
                } else if (method === "Page.javascriptDialogClosed") {
                    asking = false;
                    asked = Promise.withResolvers();
                    signals.asks(null);
                } else if (method === "Inspector.targetCrashed") signals.ended("page-crashed");
            }, () => { first.reject(new Error("web-page-closed")); signals.ended("page-closed"); });
            // A page that already asks something answers this only after the question. Until then it still sends pictures.
            asked.resolve();
            let answers = false;
            client.send("Page.enable", {}, false).then(() => { answers = true; if (!asking) asked = Promise.withResolvers(); }, () => undefined);
            await client.send("Page.startScreencast", { format: "jpeg", quality: 80 });
            // A page that asked before it was drawn for the first time has no picture until somebody answers it.
            const timer = setTimeout(() => {
                if (!answers) signals.ended("page-undrawn");
                first.reject(new Error("web-picture-missing"));
            }, ANSWER_MS);
            try { return await first.promise; } finally { clearTimeout(timer); }
        },
        async capture() {
            if (!latest) return null;
            const { session, data, screen } = latest;
            latest = null;
            // The browser sends the next picture only after this, so a slow viewer slows the browser down.
            await client.send("Page.screencastFrameAck", { sessionId: session });
            return { x: 0, y: 0, ...screen, screen, mime: "image/jpeg", data: Buffer.from(data, "base64") };
        },
        async input(input) {
            const done = perform(input);
            done.catch(() => undefined);
            await Promise.race([done, asked.promise]);
        },
        async answer(accept, text) { await client.send("Page.handleJavaScriptDialog", { accept, promptText: text }); },
        async resize({ width, height }) { await client.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false }); },
        async inspect(x, y) {
            let found;
            try {
                // It counts from the start of the page, not from the part on the screen.
                const { cssVisualViewport: view } = await client.send("Page.getLayoutMetrics");
                found = await client.send("DOM.getNodeForLocation", { x: Math.round(x + view.pageX), y: Math.round(y + view.pageY), includeUserAgentShadowDOM: false });
            } catch { return null; }
            const { nodes } = await client.send("Accessibility.getPartialAXTree", { backendNodeId: found.backendNodeId, fetchRelatives: true });
            const { frameTree } = await client.send("Page.getFrameTree");
            const named = nodes.find(node => !node.ignored && node.name?.value);
            return { role: String(named?.role?.value ?? ""), name: String(named?.name?.value ?? "").slice(0, 200), address: String(frameTree.frame.url).slice(0, 2000) };
        },
        async stop() { client?.close(); },
    };
}

/** The CCC session that started a program. Agents do not pass every variable on, so its parents are asked too. */
async function sessionOf(pid) {
    for (let next = Number(pid); next > 1;) {
        const session = /(?:^|\0)CCC_TERMINAL_SESSION=([^\0]*)/.exec(await readFile(`/proc/${next}/environ`, "utf8"))?.[1];
        if (session) return session;
        next = Number(/^PPid:\t(\d+)$/m.exec(await readFile(`/proc/${next}/status`, "utf8"))?.[1]);
    }
    return "";
}

/** The browser writes its port into its folder. With a fixed port it may have no such file, and with its usual folder it names none. */
async function devTools(folder, words) {
    const fixed = Number(words.find(word => word.startsWith("--remote-debugging-port="))?.split("=")[1]);
    if (fixed) return { port: fixed, address: (await (await fetch(`http://127.0.0.1:${fixed}/json/version`, { signal: AbortSignal.timeout(ANSWER_MS) })).json()).webSocketDebuggerUrl };
    const [line, path] = (await readFile(`${folder}/DevToolsActivePort`, "utf8")).split("\n");
    return { port: Number(line), address: `ws://127.0.0.1:${Number(line)}${path}` };
}

/** The pages of every browser of this container that has a DevTools port. Read from the running programs, not from known folders. */
export async function listWebScreens() {
    const screens = [];
    for (const pid of (await readdir("/proc")).filter(name => /^\d+$/.test(name))) {
        try {
            const words = (await readFile(`/proc/${pid}/cmdline`, "utf8")).split("\0");
            if (words.some(word => word.startsWith("--type=")) || !words.some(word => word.startsWith("--remote-debugging-port="))) continue;
            const folder = words.find(word => word.startsWith("--user-data-dir="))?.slice("--user-data-dir=".length);
            if (!/chrom/i.test(await readlink(`/proc/${pid}/exe`))) continue;
            const { port, address } = await devTools(folder, words);
            const session = await sessionOf(pid);
            const browser = await connect(address, () => undefined, () => undefined);
            // Not from /json/list: that address changes signs such as & in a title.
            let targets;
            try { targets = (await browser.send("Target.getTargets")).targetInfos; } finally { browser.close(); }
            for (const { targetId: id, type, title, url } of targets) {
                if (type === "page" && TARGET.test(id)) screens.push({ id: `web:${port}:${id}`, kind: "web", title: String(title).slice(0, 200), address: String(url).slice(0, 2000), session });
            }
        } catch { /* The program ended meanwhile, or belongs to somebody else. */ }
    }
    return screens;
}
/** @param {string} id as listed */
export function openWebScreen(id) {
    const [, port, page] = /^web:(\d{1,5}):([A-Za-z0-9-]{1,64})$/.exec(id) ?? [];
    return port ? createWebLiveSource(Number(port), page) : null;
}
