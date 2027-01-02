/** What xterm knows and its public interface does not tell. */
interface Line { isWrapped: boolean; getTrimmedLength(): number; getWidth(column: number): number; hasContent(column: number): number }
interface Buffer {
    x: number; y: number; ybase: number; ydisp: number;
    lines: {length: number; get(index: number): Line | undefined; push(line: Line): void; pop(): void};
    addMarker(line: number): {line: number; isDisposed: boolean; dispose(): void};
    getBlankLine(look?: undefined): Line;
}
/** xterm wraps lines anew from this build of Windows on. */
const wrapsAgain = 21376;
interface Term { cols: number; rows: number; options: {windowsPty?: {buildNumber?: number}}; resize(cols: number, rows: number): void }

/**
 * Gives a terminal another size in the way of the newer console of Windows. That console keeps its own copy of the screen, says where every
 * letter goes, and does not draw again after a change, so both have to wrap the lines alike. It knows nothing of the rows above the screen:
 * lines that need fewer rows leave room at the bottom, where xterm would take rows back from above and stand some rows lower from then on.
 * The option `reflowCursorLine` of xterm belongs to it. The console of Windows draws everything again, so there this changes nothing.
 */
export function resizeLikeConsole(term: Term, cols: number, rows: number) {
    const {buffer,buffers} = (term as unknown as {_core: {buffer: Buffer; buffers: {normal: Buffer}}})._core, {lines} = buffer;
    // A program with a screen of its own draws it again by itself.
    // The console of an earlier Windows, which stands in when the newer one cannot be used, draws everything again too.
    if (buffer !== buffers.normal || (term.options.windowsPty?.buildNumber ?? wrapsAgain) < wrapsAgain) return term.resize(cols,rows);
    const first = lines.get(buffer.ybase);
    if (first) first.isWrapped = false;
    const startOf = (row: number) => { while (row > 0 && lines.get(row)?.isWrapped) row--; return row; };
    // The store still gives rows behind its end that it has removed.
    const at = (row: number) => row < lines.length ? lines.get(row) : undefined;
    const goesOn = (row: number) => at(row + 1)?.isWrapped === true;
    // A wide letter that does not fit at the end of a row stands in the next one, and leaves a column that is no part of the text.
    const cellsIn = (row: number, cols: number) => goesOn(row) && lines.get(row + 1)!.getWidth(0) === 2 && !lines.get(row)!.hasContent(cols - 1) && lines.get(row)!.getWidth(cols - 1) === 1 ? cols - 1 : cols;
    const row = buffer.ybase + buffer.y, other = cols !== term.cols, atEnd = buffer.ydisp === buffer.ybase;
    const top = buffer.addMarker(buffer.ybase);
    let cells = buffer.x;
    for (let i = startOf(row); i < row; i++) cells += cellsIn(i,term.cols);
    term.resize(cols,rows);
    let last = buffer.ybase + buffer.y;
    if (other) for (last = startOf(last); goesOn(last) && cells >= cellsIn(last,cols); last++) cells -= cellsIn(last,cols);
    // Text that just fills its rows has the cursor at the beginning of the next one there, and xterm leaves it at the end.
    const fills = other && cells === cols && !at(last + 1)?.getTrimmedLength();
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
    if (fills) lines.get(buffer.ybase + buffer.y)!.isWrapped = true;
    if (other) buffer.x = fills ? 0 : Math.min(cells,cols - 1);
}
