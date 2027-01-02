/** How agents mark their text. Only what they really use: everything else stays the text that it is. */
export const bullet = /^\s*(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/, heading = /^#{1,6}\s+(.*)$/, cells = /^\s*\|(.*)\|\s*$/, rule = /^[\s|:]*-[\s|:-]*$/;
/** With backticks behind it, it is code within its line and opens nothing. */
export const fence = /^\s*(`{3,}(?!.*`)|~{3,})/;
export const cellsOf = (line: string) => cells.exec(line)![1].split(/(?<!\\)\|/).map(c => c.trim().replaceAll("\\|","|"));
const code = /(?<!`)(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/;
/** Also over lines. Two stars in code end nothing. In `2**3` and `f(**a)` they are no style: none begins behind a letter or ends behind a
 *  bracket that opens, and one from an earlier line doesn't end before a letter either. */
const strong = /(?<![\w)\]])\*\*(?=\S)((?:`[^`\n]+`|`(?![^`\n]+`)|[^`*]|\*(?!\*))+)(?<![\s([{])\*\*(?:(?!\w)|(?<=\*\*[^\n]+\*\*))/;
/** With brackets in its label and in its address, as long as they come in pairs. */
const link = /\[((?:[^[\]\n]|\[[^[\]\n]*\])+)\]\((https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)\)/;
/** What stands in angle brackets is an address to its end. */
const enclosed = /<(https?:\/\/[^\s<>]+)>/;
/** Characters of an address (RFC 3986), and letters of other languages where a word of the address begins: behind a sign, or a dot in the
 *  name of the server. Right behind an English letter or a digit they are a Korean particle, unless the word began with such letters. */
const plain = (() => {
    const sign = "[!#-&*-;=?-~]", letter = "(?:(?![\\x00-\\x7f])[\\p{L}\\p{M}\\p{N}])", word = `${letter}(?:\\w*${letter})*`;
    return new RegExp(`(https?://(?:${sign}|\\(${sign}*\\)|(?<=_)\\((?:${sign}|${letter})*\\)|(?<=[/?=&#%_-]|://[^\\s/?#]*\\.)${word})+(?<![.,;:!?]))`,"u");
})();
/** A file, as agents name one that they changed. A page cannot follow that, so its name stays without the marks. */
const file = /(?<![\w\])])!?\[([^[\]\n]+)\]\(((?![\w+.-]{2,}:(?!\d))(?=[^\s()<>]*[./])[^\s()<>]+)\)/;
/** In this order: code, strong, label and address of a link, an address in brackets, a plain one, name and path of a file. */
export const marks = new RegExp([code,strong,link,enclosed,plain,file].map(p => p.source).join("|"),"gu");

const unmarked = (text: string): string => text.replace(marks,(_all: string, _ticks: unknown, code?: string, strong?: string, label?: string, _address?: unknown, enclosed?: string, plain?: string, name?: string) =>
    code?.trim() ?? (strong === undefined ? label ?? enclosed ?? plain ?? name ?? "" : unmarked(strong)));
/** The text of an agent as one line without its marks, wherever there is no room for more. */
export function plainLine(text: string) {
    const out: string[] = [];
    let said: string[] = [], open: string | undefined;
    const flush = () => { out.push(unmarked(said.join("\n"))); said = []; };
    for (const line of text.split(/\r\n?|\n/)) {
        const mark = fence.exec(line)?.[1];
        // Nothing in a block of code means anything else.
        if (open !== undefined) { if (line.trim().length >= open.length && !line.trim().replaceAll(open[0],"")) open = undefined; else out.push(line); }
        else if (mark) { flush(); open = mark; }
        else if (cells.test(line)) { if (!rule.test(line)) said.push("· " + cellsOf(line).filter(Boolean).join(" ")); }
        else {
            const point = bullet.exec(line);
            said.push(point ? (point[1] ? line : "· " + point[2]) : heading.exec(line)?.[1] ?? line.replace(/^\s*>\s?/,""));
        }
    }
    flush();
    return out.join(" ").replace(/\s+/g," ").trim().replace(/^· /,"");
}
