import { mac, shortcutKey } from "../app/keys";

/** What the program beside the screen understands (`doc/device-lab/GUIDE__live-screen.md`). */
export type LiveInput = {type: string} & Record<string,unknown>;
interface Ports {
    send(...inputs: LiveInput[]): void;
    /** The pixel of the screen under a pointer. */
    at(event: MouseEvent): {x: number; y: number};
    /** Takes a press instead of the app, for example to point at something. */
    picks(at: {x: number; y: number}): boolean;
    /** Moves keyboard focus out of the live screen when the user presses Shift+Escape. */
    escape?(): void;
}
const buttons = ["left","middle","right"], notch = 100, slop = 8;
/** These belong to the app. With the command key everything else stays with the browser of the person. */
const commands = new Set(["a","b","c","i","u","x","y","z","Enter","ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Backspace"]);

/** Turns what a person does on `surface` into input for the app. `field` has the focus, so that the keyboard of the person composes letters such as Korean. */
export function takeInput(surface: HTMLElement, field: HTMLTextAreaElement, {send,at,picks,escape}: Ports) {
    const keys = new Map<string,string>();
    const held = new Map<number,{button: string; at: {x: number; y: number}}>();
    let turned = {x:0,y:0}, touch: {id: number; x: number; y: number; moved: boolean} | undefined;
    function release(pointerId: number, place?: {x: number; y: number}) {
        const down = held.get(pointerId);
        if (!down) return;
        held.delete(pointerId);
        send({type:"release",...(place ?? down.at),button:down.button});
    }
    function wheel(place: {x: number; y: number}, dx: number, dy: number) {
        turned = {x:turned.x + dx,y:turned.y + dy};
        const steps = {dx:Math.trunc(turned.x / notch),dy:Math.trunc(turned.y / notch)};
        turned = {x:turned.x - steps.dx * notch,y:turned.y - steps.dy * notch};
        const limit = (n: number) => Math.max(-50,Math.min(50,n)) + 0;
        if (steps.dx || steps.dy) send({type:"wheel",...place,dx:limit(steps.dx),dy:limit(steps.dy)});
    }
    surface.addEventListener("contextmenu",event => event.preventDefault());
    surface.addEventListener("pointerdown",event => {
        if (event.button > 2) return;
        event.preventDefault();
        const place = at(event);
        if (picks(place)) return;
        if (event.pointerType === "touch") { if (event.isPrimary) touch = {id:event.pointerId,x:event.clientX,y:event.clientY,moved:false}; return; }
        field.focus({preventScroll:true});
        if (held.has(event.pointerId)) release(event.pointerId,place);
        try { surface.setPointerCapture?.(event.pointerId); } catch { /* synthetic or detached pointer */ }
        const button = buttons[event.button] ?? "left";
        held.set(event.pointerId,{button,at:place});
        send({type:"press",...place,button});
    });
    surface.addEventListener("pointermove",event => {
        if (event.pointerType !== "touch") {
            const place = at(event), down = held.get(event.pointerId);
            if (down) down.at = place;
            return void send({type:"move",...place});
        }
        if (touch?.id !== event.pointerId) return;
        // A finger moves the page, as on a phone. A short touch presses.
        const dx = touch.x - event.clientX, dy = touch.y - event.clientY;
        if (!touch.moved && Math.hypot(dx,dy) < slop) return;
        touch = {id:event.pointerId,x:event.clientX,y:event.clientY,moved:true};
        wheel(at(event),dx * 2,dy * 2);
    });
    surface.addEventListener("pointerup",event => {
        if (event.pointerType !== "touch") { release(event.pointerId,at(event)); return; }
        if (touch?.id !== event.pointerId) return;
        const tapped = !touch.moved;
        touch = undefined;
        if (tapped) {
            field.focus({preventScroll:true});
            for (const type of ["press","release"] as const) send({type,...at(event),button:"left"});
        }
    });
    surface.addEventListener("pointercancel",event => {
        if (event.pointerType === "touch") { if (touch?.id === event.pointerId) touch = undefined; }
        else release(event.pointerId);
    });
    surface.addEventListener("lostpointercapture",event => {
        if (event.pointerType !== "touch") release(event.pointerId);
    });
    surface.addEventListener("wheel",event => {
        event.preventDefault();
        const scale = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 800 : 1;
        wheel(at(event),event.deltaX * scale,event.deltaY * scale);
    },{passive:false});

    /** What the keyboard wrote: composed letters, a paste, or a phone that names no keys. */
    function written() {
        const text = field.value;
        field.value = "";
        for (let from = 0, to: number; from < text.length; from = to) {
            to = from + 4000;
            // An emoji is two of these units, and half of one is no letter.
            if (to < text.length && /[\uD800-\uDBFF]/.test(text[to - 1])) to--;
            send({type:"text",text:text.slice(from,to)});
        }
    }
    field.addEventListener("compositionend",() => queueMicrotask(written));
    field.addEventListener("input",event => { if (!(event as InputEvent).isComposing) written(); });
    /** Letters that a keyboard writes with AltGr, or with Option on a Mac, such as @. They are no shortcut, so the app must not see those keys held. */
    const byThird = (event: KeyboardEvent) => event.getModifierState("AltGraph") || mac && event.altKey && !event.ctrlKey && !event.metaKey;
    function letGo() {
        for (const [name,key] of keys) if (["Control","Alt","AltGraph"].includes(key)) { keys.delete(name); send({type:"key",down:false,key}); }
    }
    field.addEventListener("keydown",event => {
        // The way out for a person without a mouse: every other key belongs to the app.
        if (event.key === "Escape" && event.shiftKey) { event.preventDefault(); escape?.(); if (document.activeElement === field) field.blur(); return; }
        if (byThird(event) && (event.key.length === 1 || event.key === "Dead")) {
            letGo();
            if (event.key === "Dead") return;
            event.preventDefault();
            return send({type:"text",text:event.key});
        }
        if (event.isComposing || event.keyCode === 229 || ["Unidentified","Dead","Process","Meta"].includes(event.key)) return;
        const command = mac ? event.metaKey : event.ctrlKey, key = command ? shortcutKey(event) : event.key;
        if (command && key.toLowerCase() === "v") { letGo(); return; }
        if (event.metaKey) {
            if (!mac || !commands.has(key.length === 1 ? key.toLowerCase() : key)) return;
            event.preventDefault();
            // The browser of a Mac tells nothing about a key that is let go while the command key is down.
            send({type:"key",down:true,key:"Control"},{type:"key",down:true,key},{type:"key",down:false,key},{type:"key",down:false,key:"Control"});
            return;
        }
        event.preventDefault();
        keys.set(event.code || key,key);
        send({type:"key",down:true,key});
    });
    field.addEventListener("keyup",event => {
        const name = event.code || event.key, key = keys.get(name);
        if (key === undefined) return;
        keys.delete(name);
        // The name under which it was pressed: with Shift let go first, A would end as a.
        send({type:"key",down:false,key});
    });
    field.addEventListener("blur",() => {
        for (const key of keys.values()) send({type:"key",down:false,key});
        keys.clear();
    });
    function reset(notify = false) {
        const captured = [...held.keys()];
        if (notify) {
            for (const id of captured) release(id);
            for (const key of keys.values()) send({type:"key",down:false,key});
        }
        held.clear();
        keys.clear();
        touch = undefined;
        turned = {x:0,y:0};
        field.value = "";
        for (const id of captured) {
            try { if (surface.hasPointerCapture?.(id)) surface.releasePointerCapture?.(id); } catch { /* synthetic or detached pointer */ }
        }
    }
    return {reset};
}
