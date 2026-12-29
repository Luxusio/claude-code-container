import { h, mark, newId } from "../ui/element";
import { pressing } from "../ui/organisms/late";

/** A list that draws only the lines in view, all of the same height. The list has the focus, and the keys move `at`.
 *  It owns its place. Without a height, for example behind another tab, the browser neither takes nor tells a scroll position,
 *  so what happens to the place meanwhile is kept here and brought to the screen as soon as there is a height again. */
export class VirtualList {
    private readonly sizer = h("div",{class:"git-sizer"});
    private readonly rows = new Map<number,HTMLElement>();
    private readonly observer = new ResizeObserver(() => this.draw());
    private readonly id = newId();
    private frame = 0;
    /** The scroll position. */
    private top = 0;
    /** The screen does not show `top` yet. */
    private owed = false;
    /** Lines longer than the list begin at their first letter again. Owed as well. */
    private left = false;
    /** The width of the list, as it was before its lines were drawn. A line that asks the page for it makes the browser arrange everything again. */
    across = 0;
    /** The cursor has to come into view: at the nearest edge or in the middle. */
    private wanted: "near" | "middle" | undefined;
    count = 0;
    private cursor = 0;
    /** What the lines stand for, where they can change their places. */
    private keys: readonly string[] = [];
    /** What the cursor was at is gone, so it only marks where the arrow keys go on. */
    private gone = false;
    /** The cursor is at something whose line nobody knows yet, so there is nothing the keys could go on from. */
    lost = false;
    private width = "";
    /** A drawing that waits for the end of a press, and whether the lines still are those that the user pressed. */
    private due: (() => void) | undefined;
    private holds = true;
    private readonly pressed = pressing(this.sizer,() => {
        const {due} = this;
        this.holds = true;
        this.due = undefined;
        due?.();
    });
    constructor(readonly host: HTMLElement, readonly height: number, private readonly render: (i: number) => HTMLElement,
        private readonly seen?: (from: number, to: number) => void) {
        host.classList.add("git-list");
        host.append(this.sizer);
        host.addEventListener("scroll",this.later,{passive:true});
        this.observer.observe(host);
    }
    /** The cursor: the line that the keys go on from. */
    get at() { return this.cursor; }
    set at(i: number) {
        this.cursor = i;
        this.gone = false;
    }
    /** The line that a key acts on. */
    get current() { return this.gone || this.lost ? undefined : this.cursor; }
    /** The lines stand for something else now. The cursor stays with what it was at. `passes`: goes on to the next line without that,
     *  because the user moved it away. To be followed by `reset`. */
    keep(keys: readonly string[], passes: (key: string) => boolean = () => false) {
        const before = this.keys, key = before[this.cursor];
        this.keys = keys;
        if (key === undefined) return;
        const places = new Map(keys.map((k,i) => [k,i])), same = places.get(key);
        if (same !== undefined) this.cursor = same;
        else {
            const left = (list: readonly string[]) => list.find(k => places.has(k));
            const near = left(before.slice(this.cursor + 1)) ?? left(before.slice(0,this.cursor).reverse());
            this.cursor = near === undefined ? 0 : places.get(near)!;
            this.gone ||= !passes(key);
        }
    }
    /** True: the user holds a line, so this runs after the click. A line that is drawn anew meanwhile would never get it. */
    late(run: () => void) {
        this.due = this.held ? run : undefined;
        return this.held;
    }
    private get held() { return this.holds && this.pressed(); }
    /** What the lines stand for is something else now, so a press on one of them must not count. */
    drop() { this.holds = !this.pressed(); }
    private readonly later = () => { this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.draw(true); }); };
    /** Draws everything in view again, after the data changed. */
    reset(count = this.count, width = this.width) {
        this.count = count;
        this.width = width;
        if (this.held) {
            this.due ??= () => this.reset();
            return;
        }
        const held = this.sizer.contains(document.activeElement);
        this.cursor = Math.min(this.cursor,Math.max(0,count - 1));
        this.sizer.style.height = count * this.height + "px";
        this.sizer.style.minWidth = width;
        for (const line of this.rows.values()) line.remove();
        this.rows.clear();
        this.draw();
        // The button that was pressed is gone. The keys go on working from here.
        if (held) this.host.focus({preventScroll:true});
    }
    /** The user may have scrolled since the last look. */
    private look() { if (this.host.clientHeight && !this.owed) this.top = this.host.scrollTop; }
    /** Brings the place to the screen. */
    private settle(space: number) {
        this.look();
        if (this.wanted && !this.lost) {
            const line = this.at * this.height, lowest = line + this.height - space;
            this.top = this.wanted === "middle" ? line - space / 2 : Math.min(line,Math.max(lowest,this.top));
            this.wanted = undefined;
            this.owed = true;
        }
        if (!this.owed) return;
        this.host.scrollTop = this.top;
        if (this.left) this.host.scrollLeft = 0;
        this.owed = this.left = false;
        // There may be fewer lines than that.
        this.look();
    }
    /** `again`: a frame later. Whoever hides the list and shows it before the next frame leaves nothing for the observer to tell. */
    draw(again = false) {
        if (this.due && this.held) return;
        const {clientHeight,clientWidth} = this.host;
        this.across = clientWidth;
        if (!clientHeight) {
            this.owed = true;
            if (!again) this.later();
            return;
        }
        this.settle(clientHeight);
        const from = Math.max(0,Math.floor(this.top / this.height) - 6);
        const to = Math.min(this.count,Math.ceil((this.top + clientHeight) / this.height) + 6);
        for (const [i,line] of this.rows) if (i < from || i >= to) {
            line.remove();
            this.rows.delete(i);
        }
        for (let i = from; i < to; i++) if (!this.rows.has(i)) this.add(i);
        mark(this.host,"aria-activedescendant",this.current === undefined ? undefined : this.rows.get(this.current)?.id);
        this.seen?.(from,to);
    }
    private add(i: number) {
        const line = this.render(i);
        line.id = this.id + "-" + i;
        line.classList.add("git-row");
        line.classList.toggle("current",i === this.current);
        line.style.top = i * this.height + "px";
        line.style.height = this.height + "px";
        this.rows.set(i,line);
        this.sizer.append(line);
    }
    row(i: number) { return this.rows.get(i); }
    /** The first line that is at least partly in view. */
    get first() {
        this.look();
        return Math.floor(this.top / this.height);
    }
    /** The next drawing brings the cursor into view, as soon as it has a line and the list a height. */
    want(where: "near" | "middle") {
        // The middle is for a line whose surroundings the user has not seen yet. A smaller wish does not replace it.
        if (this.wanted !== "middle") this.wanted = where;
    }
    /** The cursor is not wanted in view any more. */
    stay() { this.wanted = undefined; }
    go(i: number) {
        this.drop();
        this.at = i;
        this.lost = false;
        this.wanted = "near";
        this.reset();
    }
    /** The same lines are further down now, or further up. To be followed by `reset`. */
    move(lines: number) {
        this.look();
        this.top += lines * this.height;
        this.owed = true;
    }
    /** Back to the start, for other contents. To be followed by `reset`. */
    home() {
        this.drop();
        this.at = 0;
        this.keys = [];
        this.top = 0;
        this.owed = this.left = true;
        this.lost = false;
        this.wanted = undefined;
    }
    private step(key: string): number | undefined {
        const page = Math.max(1,Math.floor(this.host.clientHeight / this.height) - 1);
        const steps: Record<string,number> = {ArrowDown:1,ArrowUp:-1,PageDown:page,PageUp:-page,Home:-Infinity,End:Infinity};
        return this.count ? steps[key] : undefined;
    }
    /** The key leads on from the cursor, and nobody knows where that is. */
    waits(key: string) { return this.lost && Number.isFinite(this.step(key)); }
    /** Where arrow keys, page keys, Home and End lead. Undefined for any other key, and for one that has to wait. */
    target(key: string) {
        const step = this.gone && key === "ArrowDown" && this.count ? 0 : this.step(key);
        return step === undefined || this.waits(key) ? undefined : Math.max(0,Math.min(this.count - 1,this.at + step));
    }
    dispose() {
        this.holds = false;
        this.due = undefined;
        cancelAnimationFrame(this.frame);
        this.observer.disconnect();
        this.host.removeEventListener("scroll",this.later);
    }
}
/** Shift+F10 or the menu key. */
export const wantsMenu = (event: KeyboardEvent) => event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
