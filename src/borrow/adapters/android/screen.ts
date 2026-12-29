/** One place on the screen of Android. */
export interface Place { ref: string; kind: string; name: string; id: string; app: string; /** What is written beside it, which tells one row of a list from another. */ row: string; isFocused: boolean; /** What the field that has the focus holds now. Of a password only how long it is. */ holds?: string | number; left: number; top: number; right: number; bottom: number }

/** What takes text. A field that offers words to choose from has a kind of its own. */
export const isField = (kind: string) => /(EditText|AutoCompleteTextView)$/.test(kind);
/** What tells a place from others. A field has another name once something is in it. */
export const sortOf = (p: Place) => JSON.stringify([p.kind,p.id,isField(p.kind) ? "" : p.name]);
/** Which one a place is. Fields without a name of their own, like the boxes for the digits of a code, are told apart by their order. */
export const whichOf = (places: Map<string,Place>, place: Place, {left,top,right,bottom}: Pick<Place,"left" | "top" | "right" | "bottom"> = place) =>
    sortOf(place) + [...places.values()].filter(p => sortOf(p) === sortOf(place)).findIndex(p => p.left === left && p.top === top && p.right === right && p.bottom === bottom);
/** The field that has the focus, and which one that is. */
export function fieldIn(places: Map<string,Place>): {holds?: string | number; which: string} | undefined {
    const own = [...places.values()].find(p => p.isFocused && isField(p.kind));
    return own && {holds:own.holds,which:whichOf(places,own)};
}

const entities: Record<string,string> = {amp:"&",lt:"<",gt:">",quot:'"',apos:"'"};
const plain = (text: string) => text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi,(all,hex?: string,number?: string,name?: string) => hex ? String.fromCodePoint(parseInt(hex,16)) : number ? String.fromCodePoint(Number(number)) : entities[name!] ?? all);
const longest = 40_000;

/** What `uiautomator dump` says, as lines that an agent reads. A place without a name takes the words inside it. */
export function readScreen(xml: string): {app: string; text: string; places: Map<string,Place>} {
    const places = new Map<string,Place>(), lines: string[] = [], said: {name: string; top: number; bottom: number}[] = [];
    interface Node { depth: number; at: Record<string,string>; inner: Node[]; line?: number }
    const root: Node = {depth:-1,at:{},inner:[]}, open = [root];
    for (const [tag,close,body,alone] of xml.matchAll(/<(\/?)node\b((?:[^>"]|"[^"]*")*?)(\/?)>/g)) {
        if (close) { open.pop(); continue; }
        if (!tag) continue;
        const node: Node = {depth:0,at:Object.fromEntries([...body.matchAll(/([\w-]+)="([^"]*)"/g)].map(([,key,value]) => [key,plain(value)])),inner:[]};
        open.at(-1)!.inner.push(node);
        if (!alone) open.push(node);
    }
    const own = ({at}: Node) => at.password === "true" ? "" : at.text || at["content-desc"] || "";
    const words = (node: Node): string[] => [own(node),...node.inner.filter(n => n.at.clickable !== "true").flatMap(words)].filter(Boolean);
    const isWritten = ({at}: Node) => isField(at.class ?? "");
    const isPlace = ({at}: Node) => ["clickable","long-clickable","checkable","scrollable"].some(k => at[k] === "true") || isWritten({at} as Node);
    const walk = (node: Node, depth: number, isSaid: boolean) => {
        for (const one of node.inner) {
            const box = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(one.at.bounds ?? "")?.slice(1).map(Number), place = isPlace(one), name = place && !own(one) && one.at.scrollable !== "true" ? words(one).join(" ") : own(one);
            if (box && own(one) && !isWritten(one)) said.push({name:own(one),top:box[1],bottom:box[3]});
            const seen = box !== undefined && box[2] > box[0] && box[3] > box[1];
            if (seen && (place || name && !isSaid)) {
                const kind = (one.at.class ?? "").split(".").at(-1)!, id = (one.at["resource-id"] ?? "").replace(/^.*:id\//,""), ref = "a" + (places.size + 1);
                const state = ["checked","selected","focused","password"].filter(k => one.at[k] === "true").concat(one.at.enabled === "false" ? ["disabled"] : []);
                if (place) places.set(ref,{ref,kind,name:name.slice(0,200),id,app:one.at.package ?? "",row:"",isFocused:one.at.focused === "true",...(one.at.focused === "true" ? {holds:one.at.password === "true" ? (one.at.text ?? "").length : one.at.text ?? ""} : {}),left:box[0],top:box[1],right:box[2],bottom:box[3]});
                lines.push("  ".repeat(depth) + "- " + kind + (name ? " " + JSON.stringify(name.slice(0,2000)) : "") + (id ? " #" + id : "") + (state.length ? " (" + state.join(", ") + ")" : "") + (place ? " [ref=" + ref + "]" : ""));
                walk(one,depth + 1,isSaid || place && one.at.scrollable !== "true");
            } else walk(one,depth,isSaid);
        }
    };
    walk(root,0,false);
    for (const p of places.values()) p.row = said.filter(s => s.top < p.bottom && s.bottom > p.top).map(s => s.name).join("\n").slice(0,2000);
    const text = lines.join("\n"), app = /\bpackage="([^"]*)"/.exec(xml)?.[1] ?? "";
    return {app,text:text.length > longest ? text.slice(0,longest) + "\n(cut)" : text,places};
}
