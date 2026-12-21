// Cursors count UTF-16 units, not packets. Bucket small writes together so
// memory stays bounded even if the program flushes every single character.
const blockSize = 8192;
const maxBlocks = 32;
const readSize = 65536;

export class TerminalReplay {
    private readonly blocks: string[] = [];
    private start = 0;
    private end = 0;

    append(text: string) {
        for (let offset = 0; offset < text.length;) {
            let index = this.blocks.length - 1;
            if (index < 0 || this.blocks[index].length === blockSize) {
                if (this.blocks.length === maxBlocks) {
                    this.blocks.shift();
                    this.start += blockSize;
                }
                index = this.blocks.push("") - 1;
            }
            const n = Math.min(text.length - offset, blockSize - this.blocks[index].length);
            this.blocks[index] += text.slice(offset, offset + n);
            offset += n;
            this.end += n;
        }
    }

    read(after: number) {
        const gap = after < this.start || after > this.end;
        let cursor = gap ? this.start : after;
        let data = "";
        const target = Math.min(cursor + readSize, this.end);
        while (cursor < target) {
            const i = Math.floor((cursor - this.start) / blockSize);
            const offset = (cursor - this.start) % blockSize;
            const part = this.blocks[i].slice(offset, offset + target - cursor);
            data += part;
            cursor += part.length;
        }
        // The retained history may start partway through a surrogate pair.
        if (gap && /^[\uDC00-\uDFFF]/.test(data)) data = data.slice(1);
        if (cursor < this.end && /[\uD800-\uDBFF]$/.test(data)) {
            data = data.slice(0,-1);
            cursor--;
        }
        // Report the exact range that can no longer be shown.
        const missing = gap ? {from:Math.min(after,this.start), to:this.start} : undefined;
        return {data, cursor, gap, missing, caughtUp:cursor === this.end};
    }
}
