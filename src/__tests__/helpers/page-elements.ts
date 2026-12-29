import { vi } from "vitest";

/** As much of a document as the parts in web/ui need to be built and pressed without a browser. What the browser itself
 *  does (focus, popovers, layout) is checked by scripts/real-tests/ui-parts.mjs. */
export class StandInElement extends EventTarget {
    className = ""; dataset: Record<string,string> = {}; children: (StandInElement | string)[] = []; attributes = new Map<string,string>();
    isConnected = true; hidden = false; style: Record<string,string> = {};
    constructor(readonly tag: string) { super(); }
    private parent?: StandInElement;
    append(...nodes: (StandInElement | string)[]) {
        for (const n of nodes) if (typeof n !== "string") n.parent = this;
        this.children.push(...nodes);
    }
    replaceChildren(...nodes: (StandInElement | string)[]) {
        this.children = [];
        this.append(...nodes);
    }
    before(...nodes: StandInElement[]) { for (const n of nodes) this.parent?.insertBefore(n,this); }
    after(...nodes: StandInElement[]) {
        if (!this.parent) return;
        for (const n of nodes) n.parent = this.parent;
        this.parent.children.splice(this.parent.children.indexOf(this) + 1,0,...nodes);
    }
    insertBefore(node: StandInElement, next: StandInElement | null) {
        node.parent = this;
        const others = this.children.filter(c => c !== node), at = next ? others.indexOf(next) : -1;
        others.splice(at < 0 ? others.length : at,0,node);
        this.children = others;
        return node;
    }
    replaceWith(node: StandInElement) {
        this.parent?.insertBefore(node,this);
        this.remove();
    }
    remove() {
        this.isConnected = false;
        if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this);
    }
    setAttribute(name: string, value: string) { this.attributes.set(name,value); }
    getAttribute(name: string) { return this.attributes.get(name) ?? null; }
    removeAttribute(name: string) { this.attributes.delete(name); }
    toggleAttribute(name: string, on = !this.attributes.has(name)) { if (on) this.attributes.set(name,""); else this.attributes.delete(name); return on; }
    get classList() {
        const names = () => this.className.split(" ").filter(Boolean);
        return {
            add:(...more: string[]) => { this.className = [...names(),...more].join(" "); },
            remove:(...less: string[]) => { this.className = names().filter(n => !less.includes(n)).join(" "); },
            toggle:(name: string, on: boolean) => { this.className = [...names().filter(n => n !== name),...(on ? [name] : [])].join(" "); },
        };
    }
    get childNodes() { return this.children; }
    get firstChild() { return (this.children[0] ?? null) as StandInElement | null; }
    get nextSibling(): StandInElement | null { return (this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null) as StandInElement | null; }
    hasChildNodes() { return this.children.length > 0; }
    contains(other: unknown) { return other === this || this.all.includes(other as StandInElement); }
    matches() { return false; }
    checkValidity() { return true; }
    closest(tag: string): StandInElement | null { return this.tag === tag ? this : this.parent?.closest(tag) ?? null; }
    open = false;
    showModal() { this.open = true; }
    close() {
        this.open = false;
        // Not at once, like in a browser.
        queueMicrotask(() => {
            (this as unknown as {onclose?(): void}).onclose?.();
            this.dispatchEvent(new Event("close"));
        });
    }
    focus() { /* nobody types here */ }
    showPopover() { /* nothing is drawn */ }
    scrollIntoView() { /* nothing is drawn */ }
    hidePopover() { /* nothing is drawn */ }
    getBoundingClientRect() { return {left:0,top:0,bottom:0,width:0,height:0}; }
    get textContent(): string { return this.children.map(c => typeof c === "string" ? c : c.textContent).join(""); }
    set textContent(text: string) { this.children = text ? [text] : []; }
    get all(): StandInElement[] { return this.children.flatMap(c => typeof c === "string" ? [] : [c,...c.all]); }
    /** One class or the name of an element. */
    querySelector(selector: string) {
        return this.all.find(e => selector.startsWith(".") ? e.className.split(" ").includes(selector.slice(1)) : e.tag === selector) ?? null;
    }
    querySelectorAll(tag: string) { return this.all.filter(e => e.tag === tag); }
    /** Presses it like a user. Says whether the browser would go on, for example send the form. */
    press() {
        const event = new Event("click",{cancelable:true});
        (this as unknown as {onclick?(event: Event): void}).onclick?.(event);
        return !event.defaultPrevented;
    }
}
export function standInPage() {
    const create = (_space: string, tag = _space) => new StandInElement(tag);
    vi.stubGlobal("document",{createElement:create,createElementNS:create,body:new StandInElement("body"),addEventListener: () => { /* nobody moves a pointer */ }});
    vi.stubGlobal("MutationObserver",class { observe() { /* nothing changes by itself */ } disconnect() { /* nothing to end */ } });
    vi.stubGlobal("innerWidth",1000);
    vi.stubGlobal("innerHeight",1000);
}
export const inPage = (element: unknown) => element as StandInElement;
