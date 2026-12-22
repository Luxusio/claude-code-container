type Props<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K],"style">> & {class?: string; data?: Record<string,string>};
type Child = Node | string | undefined | false;

/** Builds elements from data. Text always becomes a text node, never HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props<K> = {}, ...children: Child[]) {
    const element = document.createElement(tag);
    const {class:name,data,...rest} = props;
    if (name) element.className = name;
    if (data) Object.assign(element.dataset,data);
    Object.assign(element,rest);
    for (const child of children) if (child) element.append(child);
    return element;
}

const paths: Record<string,string[]> = {
    brand:["M20 7 12 2 3 7v10l9 5 8-5M20 12l-8-5-5 3v4l5 3 5-3"],
    search:["M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0","m15 15 6 6"],
    inbox:["M3 13 7 4h10l4 9v7H3zM3 13h6l1 3h4l1-3h6"],
    graph:["M7 6h10M6 8v8m2 0 8-8","M4 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0M16 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0M4 18a2 2 0 1 0 4 0 2 2 0 0 0-4 0"],
    dashboard:["M3 4h8v7H3zM13 4h8v4h-8zM13 10h8v10h-8zM3 13h8v7H3z"],
    automation:["M13 2 5 13h6l-1 9 9-12h-7z"],
    account:["M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0","M15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0","M5.5 19a7 7 0 0 1 13 0"],
    folder:["M2 6v13h20V7H11L9 4H2z"],
    git:["M6 3v13m0-2c8 0 12-1 12-6","M8.5 19a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M20.500 5a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0"],
    repositories:["M5 3h14v18H7a2 2 0 0 1-2-2zM5 17h14M9 7h6"],
    editor:["m4 17 13-13 3 3L7 20l-4 1zM13 20h8"],
    terminal:["M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2","m6 9 3 3-3 3m6 0h5"],
    layout:["M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2","M3 15h18M15 4v11"],
    sidebar:["M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2","M9 4v16"],
    plus:["M12 5v14M5 12h14"],
    close:["m6 6 12 12M18 6 6 18"],
    usage:["M3 4v16h18M8 16v-5m5 5V5m5 11V8"],
    messages:["M4 5h16v11H10l-5 4v-4H4z"],
    extension:["M9 4h6v5h5v6h-5v5H9v-5H4V9h5z"],
    up:["M12 19V5m-6 6 6-6 6 6"],
    more:["M6 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0M13 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0M20 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0"],
    refresh:["M20 10a8 8 0 1 0 0 5m0-11v6h-6"],
    menu:["M4 7h16M4 12h16M4 17h16"],
};
export function icon(name: string) {
    const space = "http://www.w3.org/2000/svg", svg = document.createElementNS(space,"svg");
    for (const [key,value] of Object.entries({class:"glyph",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":"1.7","aria-hidden":"true"})) svg.setAttribute(key,value);
    for (const d of paths[name === "files" ? "folder" : name] ?? paths.dashboard) {
        const path = document.createElementNS(space,"path");
        path.setAttribute("d",d);
        svg.append(path);
    }
    return svg;
}
export const iconButton = (name: string, label: string, onclick?: () => void) =>
    h("button",{type:"button",class:"icon",title:label,ariaLabel:label,onclick:onclick ?? null},icon(name));
/** Avoids redrawing equal content, so focus, selection and an open composition are left alone. */
export function setText(element: Element, text: string) { if (element.textContent !== text) element.textContent = text; }
/** Puts an element, or takes it to another place of the document. Taken out and put in again, a frame inside would load
 *  anew and lose what the user typed there. Browsers that cannot move an element do that. */
export function keepPut(parent: Element, element: Element, before: Node | null = null) {
    const move = (parent as {moveBefore?(node: Node, child: Node | null): void}).moveBefore;
    if (move && parent.isConnected && element.isConnected) move.call(parent,element,before);
    else parent.insertBefore(element,before);
}
export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
