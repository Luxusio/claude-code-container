/** What xterm knows and its public interface does not tell. */
interface Line { isWrapped: boolean; getTrimmedLength(): number }
interface Buffer {
    x: number; y: number; ybase: number; ydisp: number;
    lines: {length: number; get(index: number): Line | undefined; push(line: Line): void; pop(): void};
    addMarker(line: number): {line: number; isDisposed: boolean; dispose(): void};
    getBlankLine(look?: undefined): Line;
}
interface Term { cols: number; rows: number; resize(cols: number, rows: number): void }

/**
 * Gives a terminal another size in the way of the newer console of Windows. That console keeps its own copy of the screen, says where every
 * letter goes, and does not draw again after a change, so both have to wrap the lines alike. It knows nothing of the rows above the screen:
 * lines that need fewer rows leave room at the bottom, where xterm would take rows back from above and stand some rows lower from then on.
 * The option `reflowCursorLine` of xterm belongs to it. The console of Windows draws everything again, so there this changes nothing.
 */
export function resizeLikeConsole(term: Term, cols: number, rows: number) {
    const {buffer,buffers} = (term as unknown as {_core: {buffer: Buffer; buffers: {normal: Buffer}}})._core, {lines} = buffer;
    // A program with a screen of its own draws it again by itself.
    if (buffer !== buffers.normal) return term.resize(cols,rows);
    const first = lines.get(buffer.ybase);
    if (first) first.isWrapped = false;
    const startOf = (row: number) => { while (row > 0 && lines.get(row)?.isWrapped) row--; return row; };
    const row = buffer.ybase + buffer.y, cells = (row - startOf(row)) * term.cols + buffer.x, other = cols !== term.cols, atEnd = buffer.ydisp === buffer.ybase;
    const top = buffer.addMarker(buffer.ybase);
    term.resize(cols,rows);
    const last = buffer.ybase + buffer.y;
    // Text that just fills its rows has the cursor at the beginning of the next one there, and xterm leaves it at the end.
    const fills = other && cells > 0 && cells / cols === last - startOf(last) + 1 && !lines.get(last + 1)?.getTrimmedLength();
    const cursor = fills ? last + 1 : last, begin = Math.max(top.isDisposed ? buffer.ybase : top.line,cursor - rows + 1);
    top.dispose();
    // A full store drops its first row for each new one.
    const kept = buffer.addMarker(begin);
    while (lines.length < kept.line + rows) lines.push(buffer.getBlankLine());
    while (lines.length > kept.line + rows) lines.pop();
    buffer.ybase = kept.line;
    buffer.y = cursor - begin;
    buffer.ydisp = atEnd ? buffer.ybase : Math.min(buffer.ydisp,buffer.ybase);
    kept.dispose();
    const now = buffer.ybase + buffer.y;
    if (fills) lines.get(now)!.isWrapped = true;
    if (Math.floor(cells / cols) === now - startOf(now)) buffer.x = cells % cols;
}
