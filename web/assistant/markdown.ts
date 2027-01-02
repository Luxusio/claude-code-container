import { h, type Child } from "../ui/element";

/** The text of an agent as elements. Only what agents really use: everything else stays the text that it is, never HTML. */
export function markdown(text: string, within = 0): HTMLElement[] {
    const lines = text.replace(/\r\n?/g,"\n").split("\n"), out: HTMLElement[] = [];
    const bullet = /^\s*(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/, heading = /^#{1,6}\s+(.*)$/, cells = /^\s*\|(.*)\|\s*$/, rule = /^[\s|:]*-[\s|:-]*$/;
    // With backticks behind it, it is code within its line and opens nothing.
    const fence = /^\s*(`{3,}(?!.*`)|~{3,})/, divider = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
    const isPlain = (line: string) => line.trim() && !bullet.test(line) && !heading.test(line) && !fence.test(line) && !cells.test(line) && !/^\s*>/.test(line) && !divider.test(line);
    const depth = (line: string) => /^\s*/.exec(line)![0].replace(/\t/g,"    ").length;
    let i = 0;
    /** The list that begins in this line. Points that are further in are a list of the point above them, and a list of the other kind is another one.
     *  Each point keeps the number that the agent gave it, because the user may answer with it. */
    function listAt(own: number, ordered: boolean): HTMLElement {
        const list = h(ordered ? "ol" : "ul");
        for (let found: RegExpExecArray | null, last: HTMLLIElement | undefined; i < lines.length && (found = bullet.exec(lines[i]));) {
            const at = depth(lines[i]);
            if (last && at > own + 1) { last.append(listAt(at,!!found[1])); continue; }
            if (at < own - 1 || !!found[1] !== ordered) break;
            let text = found[2];
            // A line that is further in belongs to the point above it.
            while (++i < lines.length && /^\s{2,}\S/.test(lines[i]) && isPlain(lines[i])) text += " " + lines[i].trim();
            last = h("li",{},...inline(text));
            if (found[1]) last.value = Number(found[1]);
            list.append(last);
        }
        return list;
    }
    while (i < lines.length) {
        const line = lines[i], open = fence.exec(line)?.[1], title = heading.exec(line)?.[1], first = bullet.exec(line);
        if (open) {
            const end = lines.findIndex((l,at) => at > i && l.trim().length >= open.length && !l.trim().replaceAll(open[0],"")), to = end < 0 ? lines.length : end;
            // Below a point of a list it stands as far in as its fence, which is no part of the code.
            const inset = new RegExp(`^[^\\S\\n]{0,${/^\s*/.exec(line)![0].length}}`);
            out.push(h("pre",{},lines.slice(i + 1,to).map(l => l.replace(inset,"")).join("\n")));
            i = to + 1;
        }
        else if (divider.test(line)) { out.push(h("hr")); i++; }
        else if (title !== undefined) { out.push(h("p",{},h("strong",{},...inline(title)))); i++; }
        else if (first) {
            out.push(listAt(depth(line),!!first[1]));
        }
        else if (cells.test(line)) {
            const rows: string[][] = [], begin = i;
            // Only the line below the head is no row. Further down, dashes are what the cells say.
            for (; i < lines.length && cells.test(lines[i]); i++) if (i > begin + 1 || !rule.test(lines[i])) rows.push(cells.exec(lines[i])![1].split(/(?<!\\)\|/).map(c => c.trim().replaceAll("\\|","|")));
            out.push(h("div",{class:"talk-table",tabIndex:0,attrs:{role:"region","aria-label":"표"}},h("table",{},...rows.map((row,at) => h("tr",{},...row.map(c => h(at ? "td" : "th",{},...inline(c))))))));
        }
        else if (/^\s*>/.test(line)) {
            const quoted: string[] = [];
            for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quoted.push(lines[i].replace(/^\s*>\s?/,""));
            // Nobody quotes deeper, and each level is a call of its own.
            out.push(h("blockquote",{},...(within < 8 ? markdown(quoted.join("\n"),within + 1) : inline(quoted.join("\n")))));
        }
        else if (line.trim()) {
            const own = [line];
            while (++i < lines.length && isPlain(lines[i])) own.push(lines[i]);
            out.push(h("p",{},...inline(own.join("\n"))));
        }
        else i++;
    }
    return out;
}
const code = /(?<!`)(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/;
/** Also over lines. Two stars in code end nothing. In `2**3` and `f(**a)` they are no style: none begins behind a letter or ends behind a
 *  bracket that opens, and one from an earlier line doesn't end before a letter either. */
const strong = /(?<![\w)\]])\*\*(?=\S)((?:`[^`\n]+`|`(?![^`\n]+`)|[^`*]|\*(?!\*))+)(?<![\s([{])\*\*(?:(?!\w)|(?<=\*\*[^\n]+\*\*))/;
/** With brackets in its label and in its address, as long as they come in pairs. */
const link = /(?:(?<![\p{L}\p{N}\])])!)?\[((?:[^[\]\n]|\[[^[\]\n]*\])+)\]\((https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)\)/u;
/** What stands in angle brackets is an address to its end. */
const enclosed = /<(https?:\/\/[^\s<>]+)>/;
/** Characters of an address (RFC 3986), and letters of other languages where a word of the address begins: behind a sign, or a dot in the
 *  name of the server. Right behind an English letter or a digit they are a Korean particle, unless the word began with such letters. */
const plain = (() => {
    const sign = "[!#-&*-;=?-Z_a-z~]", letter = "(?:(?![\\x00-\\x7f])[\\p{L}\\p{M}\\p{N}])", word = `${letter}(?:\\w*${letter})*`;
    return new RegExp(`(https?://(?:${sign}|\\(${sign}*\\)|\\[${sign}*\\]|(?<=_)\\((?:${sign}|${letter})*\\)|(?<=[/?=&#%_-]|://[^\\s/?#]*\\.)${word})+(?<![.,;:!?]))`,"u");
})();
/** A file, as agents name one that they changed. A page cannot follow that, so its name stays without the marks. */
const file = /(?<![\w\])])!?\[([^[\]\n]+)\]\(((?![\w+.-]{2,}:(?!\d))(?=[^\s()<>]*[./])[^\s()<>]+)\)/;
const parts = new RegExp([code,strong,link,enclosed,plain,file].map(p => p.source).join("|"),"gu");
/** Code first: nothing in it means anything else. Only web addresses become links, and each shows where it leads. */
function inline(text: string): Child[] {
    const out: Child[] = [];
    let from = 0;
    for (const found of text.matchAll(parts)) {
        out.push(text.slice(from,found.index));
        from = found.index + found[0].length;
        const [,,code,strong,label,address,enclosed,plain,name,path] = found, href = address ?? enclosed ?? plain;
        out.push(code !== undefined ? h("code",{},code.replace(/^ (?=.*\S)(.*) $/,"$1")) : strong !== undefined ? h("strong",{},...inline(strong)) : name !== undefined ? h("span",{tip:path},name)
            : h("a",{href,tip:href,target:"_blank",rel:"noopener noreferrer"},label ?? href));
    }
    out.push(text.slice(from));
    return out;
}
