import { h, mark, newId } from "../ui/element";

/** A list that draws only the lines in view, all of the same height. The list has the focus, and the keys move `at`. */
export class VirtualList {
    private readonly sizer = h("div",{class:"git-sizer"});
    private readonly rows = new Map<number,HTMLElement>();
    private readonly observer = new ResizeObserver(() => this.draw());
    private readonly id = newId();
    private frame = 0;
    count = 0;
    at = 0;
    constructor(readonly host: HTMLElement, readonly height: number, private readonly render: (i: number) => HTMLElement,
        private readonly seen?: (from: number, to: number) => void) {
        host.classList.add("git-list");
        host.append(this.sizer);
        host.addEventListener("scroll",this.later,{passive:true});
        this.observer.observe(host);
    }
    private readonly later = () => { this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.draw(); }); };
    /** Draws everything in view again, after the data changed. */
    reset(count = this.count, width = this.sizer.style.minWidth) {
        const held = this.sizer.contains(document.activeElement);
        this.count = count;
        this.at = Math.min(this.at,Math.max(0,count - 1));
        this.sizer.style.height = count * this.height + "px";
        this.sizer.style.minWidth = width;
        for (const line of this.rows.values()) line.remove();
        this.rows.clear();
        this.draw();
        // The button that was pressed is gone. The keys go on working from here.
        if (held) this.host.focus({preventScroll:true});
    }
    draw() {
        const {scrollTop,clientHeight} = this.host;
        if (!clientHeight) return;
        const from = Math.max(0,Math.floor(scrollTop / this.height) - 6);
        const to = Math.min(this.count,Math.ceil((scrollTop + clientHeight) / this.height) + 6);
        for (const [i,line] of this.rows) if (i < from || i >= to) {
            line.remove();
            this.rows.delete(i);
        }
        for (let i = from; i < to; i++) if (!this.rows.has(i)) this.add(i);
        mark(this.host,"aria-activedescendant",this.rows.get(this.at)?.id);
        this.seen?.(from,to);
    }
    private add(i: number) {
        const line = this.render(i);
        line.id = this.id + "-" + i;
        line.classList.add("git-row");
        line.classList.toggle("current",i === this.at);
        line.style.top = i * this.height + "px";
        line.style.height = this.height + "px";
        this.rows.set(i,line);
        this.sizer.append(line);
    }
    row(i: number) { return this.rows.get(i); }
    show(i: number, center = false) {
        const top = i * this.height, {scrollTop,clientHeight} = this.host;
        if (center) this.host.scrollTop = top - clientHeight / 2;
        else if (top < scrollTop) this.host.scrollTop = top;
        else if (top + this.height > scrollTop + clientHeight) this.host.scrollTop = top + this.height - clientHeight;
        this.draw();
    }
    go(i: number) {
        this.at = i;
        this.reset();
        this.show(i);
    }
    /** Where arrow keys, page keys, Home and End lead. Undefined for any other key. */
    target(key: string) {
        const page = Math.max(1,Math.floor(this.host.clientHeight / this.height) - 1);
        const steps: Record<string,number> = {ArrowDown:1,ArrowUp:-1,PageDown:page,PageUp:-page,Home:-Infinity,End:Infinity};
        return this.count && key in steps ? Math.max(0,Math.min(this.count - 1,this.at + steps[key])) : undefined;
    }
    dispose() {
        cancelAnimationFrame(this.frame);
        this.observer.disconnect();
        this.host.removeEventListener("scroll",this.later);
    }
}
/** Shift+F10 or the menu key. */
export const wantsMenu = (event: KeyboardEvent) => event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
