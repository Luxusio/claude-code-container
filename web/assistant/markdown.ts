import { h, type Child } from "../ui/element";

/** The text of an agent as elements. Only what agents really use: everything else stays the text that it is, never HTML. */
export function markdown(text: string): HTMLElement[] {
    const lines = text.replace(/\r\n?/g,"\n").split("\n"), out: HTMLElement[] = [];
    const bullet = /^\s*(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/, heading = /^#{1,6}\s+(.*)$/, fence = /^\s*(`{3,}|~{3,})/, cells = /^\s*\|(.*)\|\s*$/;
    const isPlain = (line: string) => line.trim() && !bullet.test(line) && !heading.test(line) && !fence.test(line) && !cells.test(line) && !/^\s*>/.test(line);
    for (let i = 0; i < lines.length;) {
        const line = lines[i], open = fence.exec(line)?.[1], title = heading.exec(line)?.[1], first = bullet.exec(line);
        if (open) {
            const end = lines.findIndex((l,at) => at > i && l.trim() === open), to = end < 0 ? lines.length : end;
            out.push(h("pre",{},lines.slice(i + 1,to).join("\n")));
            i = to + 1;
        }
        else if (title !== undefined) { out.push(h("p",{},h("strong",{},...inline(title)))); i++; }
        else if (first) {
            const items: HTMLElement[] = [], list = h(first[1] ? "ol" : "ul");
            if (first[1]) list.setAttribute("start",first[1]);
            for (let found: RegExpExecArray | null; i < lines.length && (found = bullet.exec(lines[i]));) {
                let own = found[2];
                // A line that is further in belongs to the point above it.
                while (++i < lines.length && /^\s{2,}\S/.test(lines[i]) && isPlain(lines[i])) own += " " + lines[i].trim();
                items.push(h("li",{},...inline(own)));
            }
            list.append(...items);
            out.push(list);
        }
        else if (cells.test(line)) {
            const rows: string[][] = [];
            for (; i < lines.length && cells.test(lines[i]); i++) if (!/^[\s|:-]+$/.test(lines[i])) rows.push(cells.exec(lines[i])![1].split("|").map(c => c.trim()));
            out.push(h("div",{class:"talk-table"},h("table",{},...rows.map((row,at) => h("tr",{},...row.map(c => h(at ? "td" : "th",{},...inline(c))))))));
        }
        else if (/^\s*>/.test(line)) {
            const quoted: string[] = [];
            for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quoted.push(lines[i].replace(/^\s*>\s?/,""));
            out.push(h("blockquote",{},...inline(quoted.join("\n"))));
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
/** Code first: nothing in it means anything else. Only web addresses become links, and each shows where it leads. */
function inline(text: string): Child[] {
    const out: Child[] = [], parts = /`([^`\n]+)`|\*\*(?=\S)([^\n]+?)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()"']*[^\s<>()"'.,;:!?])/g;
    let from = 0;
    for (const found of text.matchAll(parts)) {
        out.push(text.slice(from,found.index));
        from = found.index + found[0].length;
        const [,code,strong,label,address,plain] = found, href = address ?? plain;
        out.push(code !== undefined ? h("code",{},code) : strong !== undefined ? h("strong",{},...inline(strong))
            : h("a",{href,title:href,target:"_blank",rel:"noopener noreferrer"},label ?? plain));
    }
    out.push(text.slice(from));
    return out;
}
