import { encodeBgrxPng } from "../adapters/png.mjs";
import { access } from "fs/promises";
import { setTimeout } from "timers/promises";
import { DISPLAY } from "../context.mjs";
import { connectX11 } from "./x11-client.mjs";

const KEY_PRESS = 2, KEY_RELEASE = 3, BUTTON_PRESS = 4, BUTTON_RELEASE = 5, MOTION = 6;
const BUTTONS = { left: 1, middle: 2, right: 3 };
// Names of KeyboardEvent.key, with the keysym of X11.
const KEYS = {
    Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, Pause: 0xff13, ScrollLock: 0xff14, Escape: 0xff1b,
    Home: 0xff50, ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54, PageUp: 0xff55, PageDown: 0xff56, End: 0xff57,
    PrintScreen: 0xff61, Insert: 0xff63, ContextMenu: 0xff67, NumLock: 0xff7f, Delete: 0xffff,
    Shift: 0xffe1, Control: 0xffe3, CapsLock: 0xffe5, Alt: 0xffe9, Meta: 0xffeb,
    ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, 0xffbe + index])),
};
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta"]);
const KEYS_LEFT_FREE = 4, LETTERS_AT_ONCE = 8, NEW_KEYS_MS = 100, LETTER_PAUSE_MS = 12;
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
    const held = new Set(), pressed = new Set();
    /** Keys without a use of their own that give a letter now, the one used last at the end. */
    const lent = new Map();
    const stroke = code => client.fake([{ type: KEY_PRESS, detail: code }, { type: KEY_RELEASE, detail: code }]);
    /** Other programs that type here need a free key too. */
    const freeKeys = keys => keys.filter(key => key.symbols.every(symbol => symbol === 0)).slice(KEYS_LEFT_FREE).map(key => key.code);
    /** Gives these letters keys of their own, whatever the layout of this display is. Apps learn about it a moment later and take what a key
     *  gave before until then, so all letters get their keys at once, and a key keeps its letter for as long as possible. */
    async function lend(symbols, keys) {
        const gives = new Map(keys.map(key => [key.code, key.symbols]));
        for (const [symbol, code] of lent) if (gives.get(code)?.[0] !== symbol) lent.delete(symbol);
        const free = freeKeys(keys), missing = symbols.filter(symbol => !lent.has(symbol));
        for (const symbol of symbols) if (lent.has(symbol)) { const code = lent.get(symbol); lent.delete(symbol); lent.set(symbol, code); }
        // The app may not have read the last letters yet.
        if (missing.length > free.length) await setTimeout(NEW_KEYS_MS);
        for (const symbol of missing) {
            let code = free.shift();
            if (code === undefined) {
                const oldest = [...lent].find(([other]) => !symbols.includes(other));
                if (!oldest) throw new Error("x11-key-unknown");
                lent.delete(oldest[0]);
                code = oldest[1];
            }
            lent.set(symbol, code);
            client.setKey(code, symbol);
        }
        if (missing.length) { await client.fake([]); await setTimeout(NEW_KEYS_MS); }
    }
    async function typeText(text) {
        const keys = await client.keys(), modifiers = keys.filter(({ code, symbols }) => pressed.has(code) && [...MODIFIERS].some(name => symbols[0] === KEYS[name]));
        const symbols = [...text.replace(/\r\n?/g, "\n")].map(letter => keysym(letter === "\n" ? "Enter" : letter === "\t" ? "Tab" : letter)).filter(symbol => symbol !== null);
        // A pasted text can come while Control is still held down.
        await client.fake(modifiers.map(({ code }) => ({ type: KEY_RELEASE, detail: code })));
        try {
            while (symbols.length) {
                const now = await client.keys(), own = new Map(now.filter(({ code }) => ![...lent.values()].includes(code)).map(key => [key.symbols[0], key.code]).reverse());
                const part = [], letters = new Set(), most = Math.max(1, Math.min(LETTERS_AT_ONCE, freeKeys(now).length + lent.size));
                while (symbols.length && (own.has(symbols[0]) || letters.has(symbols[0]) || letters.size < most)) {
                    if (!own.has(symbols[0])) letters.add(symbols[0]);
                    part.push(symbols.shift());
                }
                await lend([...letters], now);
                for (const symbol of part) {
                    await stroke(own.get(symbol) ?? lent.get(symbol));
                    await setTimeout(LETTER_PAUSE_MS);
                }
            }
        } finally { await client.fake(modifiers.map(({ code }) => ({ type: KEY_PRESS, detail: code }))); }
    }
    /** The person's keyboard may have another layout than this display. So a letter that needs another Shift here is typed with a key of its own. */
    async function pressKey({ key, down }) {
        const symbol = keysym(key), named = Object.hasOwn(KEYS, key), keys = symbol === null ? [] : await client.keys();
        const found = keys.filter(({ code }) => ![...lent.values()].includes(code)).flatMap(({ code, symbols }) => symbols.flatMap((other, column) => other === symbol ? [{ code, column }] : []))
            .sort((one, other) => one.column - other.column);
        if (MODIFIERS.has(key)) { if (down) held.add(key); else held.delete(key); }
        if (!down) {
            const codes = found.map(({ code }) => code).filter(code => pressed.delete(code));
            if (codes.length) await client.fake(codes.map(detail => ({ type: KEY_RELEASE, detail })));
            return;
        }
        const command = ["Control", "Alt", "Meta"].some(name => held.has(name));
        const fitting = found.find(({ column }) => column === (held.has("Shift") ? 1 : 0)) ?? (named || command ? found[0] : undefined);
        if (fitting) {
            pressed.add(fitting.code);
            await client.fake([{ type: KEY_PRESS, detail: fitting.code }]);
        } else if (symbol === null || named || command) throw new Error("x11-key-unknown");
        else { await lend([symbol], keys); await stroke(lent.get(symbol)); }
    }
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
                await typeText(input.text);
                return;
            }
            if (input.type === "key") {
                await pressKey(input);
                return;
            }
            const events = [{ type: MOTION, x: input.x, y: input.y }];
            if (input.type === "press" || input.type === "release") events.push({ type: input.type === "press" ? BUTTON_PRESS : BUTTON_RELEASE, detail: BUTTONS[input.button] });
            if (input.type === "wheel") for (const [steps, less, more] of [[input.dy, 4, 5], [input.dx, 6, 7]]) {
                for (let step = 0; step < Math.abs(steps); step++) events.push({ type: BUTTON_PRESS, detail: steps < 0 ? less : more }, { type: BUTTON_RELEASE, detail: steps < 0 ? less : more });
            }
            await client.fake(events);
        },
        async stop() {
            try {
                for (const code of lent.values()) client.setKey(code, 0);
                if (lent.size) await client.fake([]);
            } catch { /* The display is gone. */ }
            client?.close();
        },
    };
}
