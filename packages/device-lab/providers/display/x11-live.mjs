import { execFile } from "child_process";
import { promisify } from "util";
import { encodeBgrxPng } from "../adapters/png.mjs";
import { access } from "fs/promises";
import { DISPLAY } from "../context.mjs";
import { connectX11 } from "./x11-client.mjs";

const run = promisify(execFile);
const KEY_PRESS = 2, KEY_RELEASE = 3, BUTTON_PRESS = 4, BUTTON_RELEASE = 5, MOTION = 6;
/** What one character takes at most: xdotool waits 12 ms after it, and an unknown one needs a new key first. */
const TYPE_MS = 30;
const BUTTONS = { left: 1, middle: 2, right: 3 };
// Names of KeyboardEvent.key, with the keysym of X11.
const KEYS = {
    Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, Pause: 0xff13, ScrollLock: 0xff14, Escape: 0xff1b,
    Home: 0xff50, ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54, PageUp: 0xff55, PageDown: 0xff56, End: 0xff57,
    PrintScreen: 0xff61, Insert: 0xff63, ContextMenu: 0xff67, NumLock: 0xff7f, Delete: 0xffff,
    Shift: 0xffe1, Control: 0xffe3, CapsLock: 0xffe5, Alt: 0xffe9, Meta: 0xffeb,
    ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, 0xffbe + index])),
};
function keysym(key) {
    if (Object.hasOwn(KEYS, key)) return KEYS[key];
    const letters = [...key];
    if (letters.length !== 1) return null;
    const code = letters[0].codePointAt(0);
    return code < 0x20 || (code >= 0x7f && code < 0xa0) ? null : code < 0x100 ? code : 0x1000000 + code;
}

/** The display of this container, if an app shows something there. It always runs for the clipboard, and is empty then. */
export async function listX11Screens(display = DISPLAY) {
    try { await access(`/tmp/.X11-unix/X${display.slice(1)}`); } catch { return []; }
    let client;
    try {
        client = await connectX11(display, { damaged() {}, resized() {}, closed() {} });
        const names = await client.windows();
        return names.length ? [{ id: "x11", kind: "x11", title: names.findLast(Boolean) ?? "", address: "", session: "" }] : [];
    } catch { return []; } finally { client?.close(); }
}

/** The display of a Linux desktop, such as the one of a CCC container. @param {string} [display] */
export function createX11LiveSource(display = DISPLAY) {
    let client, screen, area = null;
    const everything = () => ({ x: 0, y: 0, ...screen });
    const add = more => {
        if (!area) { area = more; return; }
        const x = Math.min(area.x, more.x), y = Math.min(area.y, more.y);
        area = { x, y, width: Math.max(area.x + area.width, more.x + more.width) - x, height: Math.max(area.y + area.height, more.y + more.height) - y };
    };
    return {
        kind: "x11",
        async start(signals) {
            client = await connectX11(display, {
                damaged(more) { add(more); signals.changed(); },
                resized(size) { screen = size; area = everything(); signals.changed(); },
                closed: signals.ended,
            });
            screen = client.size;
            area = everything();
            return screen;
        },
        async capture() {
            if (!area) return null;
            const size = screen, x = Math.max(0, area.x), y = Math.max(0, area.y);
            const part = { x, y, width: Math.min(size.width, area.x + area.width) - x, height: Math.min(size.height, area.y + area.height) - y };
            area = null;
            client.clearDamage();
            if (part.width <= 0 || part.height <= 0) return null;
            let pixels;
            try { pixels = await client.image(part); }
            catch (error) {
                // A smaller screen makes the old area invalid. The new size asks for a whole picture.
                if (screen !== size) return null;
                throw error;
            }
            return { ...part, screen: size, mime: "image/png", data: await encodeBgrxPng(pixels, part.width, part.height) };
        },
        async input(input) {
            if (input.type === "text") {
                await run("xdotool", ["type", "--clearmodifiers", "--", input.text], { env: { ...process.env, DISPLAY: display }, timeout: 30_000 + input.text.length * TYPE_MS });
                return;
            }
            if (input.type === "key") {
                const symbol = keysym(input.key), detail = symbol === null ? null : await client.keycode(symbol);
                if (detail === null) throw new Error("x11-key-unknown");
                await client.fake([{ type: input.down ? KEY_PRESS : KEY_RELEASE, detail }]);
                return;
            }
            const events = [{ type: MOTION, x: input.x, y: input.y }];
            if (input.type === "press" || input.type === "release") events.push({ type: input.type === "press" ? BUTTON_PRESS : BUTTON_RELEASE, detail: BUTTONS[input.button] });
            if (input.type === "wheel") for (const [steps, less, more] of [[input.dy, 4, 5], [input.dx, 6, 7]]) {
                for (let step = 0; step < Math.abs(steps); step++) events.push({ type: BUTTON_PRESS, detail: steps < 0 ? less : more }, { type: BUTTON_RELEASE, detail: steps < 0 ? less : more });
            }
            await client.fake(events);
        },
        async stop() { client?.close(); },
    };
}
