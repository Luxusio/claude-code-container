import { reopened, safeEnd, type Inside } from "./escapes.js";
import type { Picture, Screen, TerminalSize } from "./screen.js";

// Cursors count UTF-16 units, not packets. Bucket small writes together so
// memory stays bounded even if the program flushes every single character.
const blockSize = 8192;
const maxBlocks = 32;
const readSize = 65536;
/** So much may wait for the screen before the program has to. */
const maxWaiting = 1 << 20;

interface Resized extends TerminalSize { at: number }

/** The latest output of a session as it was, and a picture of everything before. Together they give a new page exactly the
 *  terminal of a page that followed from the beginning, except for the oldest rows above the screen. */
export class TerminalReplay {
    private readonly blocks: string[] = [];
    private start = 0;
    private end = 0;
    /** Sizes that the terminal got while it printed what is kept. The first one holds at `start`. */
    private sizes: Resized[];
    private screen: Screen | undefined;
    /** What the last kept block began with, before it was cut. */
    private torn = "";
    private inside: Inside;
    private waiting = 0;
    private drained: Promise<void> | undefined;
    private last: Promise<Picture> | undefined;
    private pictureAt: number | undefined;
    private closed = false;

    constructor(size: TerminalSize = {cols:80,rows:24}, private readonly create?: (size: TerminalSize) => Screen) {
        this.sizes = [{at:0,...size}];
    }

    resize({cols,rows}: TerminalSize) {
        const last = this.sizes.at(-1)!;
        if (last.cols === cols && last.rows === rows) return;
        if (last.at === this.end) this.sizes.pop();
        this.sizes.push({at:this.end,cols,rows});
    }
    /** Undefined, or the time until which the program should print no more. */
    append(text: string): Promise<void> | undefined {
        for (let offset = 0; offset < text.length;) {
            let index = this.blocks.length - 1;
            if (index < 0 || this.blocks[index].length === blockSize) {
                if (this.blocks.length === maxBlocks) this.drop();
                index = this.blocks.push("") - 1;
            }
            const n = Math.min(text.length - offset, blockSize - this.blocks[index].length);
            this.blocks[index] += text.slice(offset, offset + n);
            offset += n;
            this.end += n;
        }
        if (this.closed || this.waiting < maxWaiting || !this.screen) return undefined;
        return this.drained ??= this.screen.settled().finally(() => { this.drained = undefined; });
    }
    /** The oldest block goes from the text into the picture. */
    private drop() {
        const block = this.blocks.shift()!, from = this.start, to = from + blockSize;
        this.start = to;
        if (this.create && !this.closed) {
            this.screen ??= this.create(this.sizes[0]);
            let at = from;
            for (const size of this.sizes) if (size.at > from && size.at < to) {
                this.draw(block.slice(at - from,size.at - from));
                this.screen.resize(size);
                at = size.at;
            }
            this.draw(block.slice(at - from));
        }
        const now = this.sizes.filter(size => size.at <= to).length - 1, next = this.sizes[now];
        if (this.screen && !this.closed && next.at === to && now > 0) this.screen.resize(next);
        this.sizes = [{...next,at:to},...this.sizes.slice(now + 1)];
    }
    private draw(text: string) {
        const whole = this.torn + text, {safe,inside} = safeEnd(whole,this.inside), ready = whole.slice(0,safe), screen = this.screen!;
        this.torn = whole.slice(safe);
        this.inside = inside;
        this.waiting += ready.length;
        screen.write(ready);
        void screen.settled().finally(() => { this.waiting -= ready.length; }).catch(() => undefined);
    }
    /** Nothing will be printed any more. The picture stays, the terminal behind it goes. */
    close() {
        this.closed = true;
        const {screen} = this;
        if (!screen || this.last) return;
        this.pictureAt = this.start;
        this.last = screen.picture();
        void this.last.catch(() => undefined).then(() => screen.dispose());
    }

    read(after: number) {
        const gap = after < this.start || after > this.end;
        let cursor = gap ? this.start : after;
        const from = cursor;
        let data = "";
        const target = Math.min(cursor + readSize, this.end);
        while (cursor < target) {
            const i = Math.floor((cursor - this.start) / blockSize);
            const offset = (cursor - this.start) % blockSize;
            const part = this.blocks[i].slice(offset, offset + target - cursor);
            data += part;
            cursor += part.length;
        }
        const picture = gap && this.screen && (this.pictureAt === undefined || this.pictureAt === this.start) ? this.last ?? this.screen.picture() : undefined;
        // The retained history may start partway through a surrogate pair.
        const half = gap && !picture && /^[\uDC00-\uDFFF]/.test(data);
        if (half) data = data.slice(1);
        if (cursor < this.end && /[\uD800-\uDBFF]$/.test(data)) {
            data = data.slice(0,-1);
            cursor--;
        }
        // The picture ends where the text can be cut, and what is left of the block before comes with the text.
        const lead = picture ? reopened(this.inside) + this.torn : "", first = this.sizes.filter(size => size.at <= from).at(-1) ?? this.sizes[0];
        const sizes = [{...first,at:0},...this.sizes.filter(size => size.at > from && size.at <= cursor)
            .map(size => ({...size,at:size.at - from - (half ? 1 : 0) + lead.length}))];
        // Report the exact range that can no longer be read.
        const missing = gap ? {from:Math.min(after,this.start), to:this.start} : undefined;
        return {data:lead + data, cursor, gap, missing, picture, sizes, end:this.end, caughtUp:cursor === this.end};
    }
}
