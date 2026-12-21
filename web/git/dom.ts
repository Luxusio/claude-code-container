type Child = Node | string | undefined | false;
type Props = {class?: string; title?: string; disabled?: boolean; hidden?: boolean; value?: string; type?: string; placeholder?: string; checked?: boolean; tabIndex?: number;
    onclick?: (e: MouseEvent) => void; onchange?: () => void; oninput?: () => void; [attribute: `aria-${string}` | `data-${string}`]: string | undefined; role?: string; for?: string; name?: string; rows?: number};
/** All text goes through text nodes. Nothing from a repository is ever read as HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    for (const [key,value] of Object.entries(props)) {
        if (value === undefined) continue;
        if (key === "class") node.className = value as string;
        else if (key.includes("-") || key === "role" || key === "for") node.setAttribute(key,value as string);
        else (node as unknown as Record<string,unknown>)[key] = value;
    }
    for (const child of children) if (child !== undefined && child !== false) node.append(child);
    return node;
}
export const button = (text: string, onclick: (e: MouseEvent) => void, props: Props = {}) => el("button",{type:"button",onclick,...props},text);
export const time = (seconds: number) => seconds ? new Date(seconds * 1000).toLocaleString("ko-KR",{dateStyle:"short",timeStyle:"short"}) : "";

/** Shows only the rows in view. Every row has the same height. */
export class VirtualList {
    private readonly sizer = el("div",{class:"git-sizer"});
    private readonly rows = new Map<number,HTMLElement>();
    private readonly observer = new ResizeObserver(() => this.draw());
    private frame = 0;
    count = 0;
    constructor(readonly host: HTMLElement, readonly height: number, private readonly render: (i: number) => HTMLElement, private readonly seen?: (from: number, to: number) => void) {
        host.classList.add("git-list");
        host.append(this.sizer);
        host.addEventListener("scroll",this.later,{passive:true});
        this.observer.observe(host);
    }
    private readonly later = () => { this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.draw(); }); };
    /** Draws everything in view again, after the data changed. */
    reset(count: number, width = "") {
        this.count = count;
        this.sizer.style.height = count * this.height + "px";
        this.sizer.style.minWidth = width;
        for (const row of this.rows.values()) row.remove();
        this.rows.clear();
        this.draw();
    }
    draw() {
        const {scrollTop,clientHeight} = this.host;
        if (!clientHeight) return;
        const from = Math.max(0,Math.floor(scrollTop / this.height) - 6), to = Math.min(this.count,Math.ceil((scrollTop + clientHeight) / this.height) + 6);
        for (const [i,row] of this.rows) if (i < from || i >= to) { row.remove(); this.rows.delete(i); }
        for (let i = from; i < to; i++) if (!this.rows.has(i)) {
            const row = this.render(i);
            row.classList.add("git-row");
            row.style.top = i * this.height + "px"; row.style.height = this.height + "px";
            this.rows.set(i,row);
            this.sizer.append(row);
        }
        this.seen?.(from,to);
    }
    row(i: number) { return this.rows.get(i); }
    show(i: number, center = false) {
        const top = i * this.height, {scrollTop,clientHeight} = this.host;
        if (center) this.host.scrollTop = top - clientHeight / 2;
        else if (top < scrollTop) this.host.scrollTop = top;
        else if (top + this.height > scrollTop + clientHeight) this.host.scrollTop = top + this.height - clientHeight;
        this.draw();
    }
    get page() { return Math.max(1,Math.floor(this.host.clientHeight / this.height) - 1); }
    dispose() { cancelAnimationFrame(this.frame); this.observer.disconnect(); this.host.removeEventListener("scroll",this.later); }
}
/** Arrow keys, page keys, Home and End over a list. Returns the new position. */
export function move(key: string, at: number, list: VirtualList) {
    const steps: Record<string,number> = {ArrowDown:1,ArrowUp:-1,PageDown:list.page,PageUp:-list.page,Home:-Infinity,End:Infinity};
    return key in steps ? Math.max(0,Math.min(list.count - 1,at + steps[key])) : undefined;
}

export interface MenuItem { text: string; run(): void; danger?: boolean }
export function openMenu(root: HTMLElement, at: HTMLElement, items: MenuItem[]) {
    root.querySelector(".git-menu")?.dispatchEvent(new Event("close"));
    const menu = el("div",{class:"git-menu",role:"menu"});
    const close = () => { menu.remove(); document.removeEventListener("pointerdown",outside,true); };
    const outside = (e: Event) => { if (!menu.contains(e.target as Node)) close(); };
    for (const item of items) menu.append(button(item.text,() => { close(); item.run(); },{role:"menuitem",class:item.danger ? "danger" : ""}));
    menu.addEventListener("close",close);
    menu.addEventListener("keydown",e => {
        const all = [...menu.children] as HTMLElement[], i = all.indexOf(document.activeElement as HTMLElement);
        if (e.key === "Escape") { close(); at.focus(); } else if (e.key === "ArrowDown") all[(i + 1) % all.length].focus(); else if (e.key === "ArrowUp") all[(i + all.length - 1) % all.length].focus(); else return;
        e.preventDefault(); e.stopPropagation();
    });
    root.append(menu);
    const outer = root.getBoundingClientRect(), r = at.getBoundingClientRect();
    menu.style.left = Math.max(4,Math.min(r.left - outer.left,outer.width - menu.offsetWidth - 4)) + "px";
    menu.style.top = Math.max(4,Math.min(r.bottom - outer.top,outer.height - menu.offsetHeight - 4)) + "px";
    document.addEventListener("pointerdown",outside,true);
    (menu.firstElementChild as HTMLElement | null)?.focus();
}
