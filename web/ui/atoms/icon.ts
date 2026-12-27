const paths: Record<string,string[]> = {
    brand:["M20 7 12 2 3 7v10l9 5 8-5M20 12l-8-5-5 3v4l5 3 5-3"],
    search:["M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0","m15 15 6 6"],
    home:["M3 11 12 3l9 8M5 9.500V20h5v-6h4v6h5V9.500"],
    graph:["M7 6h10M6 8v8m2 0 8-8","M4 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0M16 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0M4 18a2 2 0 1 0 4 0 2 2 0 0 0-4 0"],
    dashboard:["M3 4h8v7H3zM13 4h8v4h-8zM13 10h8v10h-8zM3 13h8v7H3z"],
    automation:["M13 2 5 13h6l-1 9 9-12h-7z"],
    account:["M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0","M15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0","M5.5 19a7 7 0 0 1 13 0"],
    folder:["M2 6v13h20V7H11L9 4H2z"],
    git:["M6 3v13m0-2c8 0 12-1 12-6","M8.5 19a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M20.500 5a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0"],
    repositories:["M5 3h14v18H7a2 2 0 0 1-2-2zM5 17h14M9 7h6"],
    editor:["m4 17 13-13 3 3L7 20l-4 1zM13 20h8"],
    terminal:["M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2","m6 9 3 3-3 3m6 0h5"],
    prompt:["m5 7 5 5-5 5M12 18h7"],
    layout:["M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2","M3 15h18M15 4v11"],
    sidebar:["M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2","M9 4v16"],
    plus:["M12 5v14M5 12h14"],
    undo:["M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-4"],
    archive:["M3 4h18v5H3zM5 9v11h14V9M10 13h4"],
    bell:["M6 16V10a6 6 0 0 1 12 0v6l2 2H4zM10 21h4"],
    edit:["m4 16 12-12 4 4L8 20H4zM14 6l4 4"],
    close:["m6 6 12 12M18 6 6 18"],
    messages:["M4 5h16v11H10l-5 4v-4H4z"],
    plugin:["M9 4h6v5h5v6h-5v5H9v-5H4V9h5z"],
    attach:["M20 11.500 11.700 19.800a5 5 0 0 1-7.100-7.100l8.500-8.500a3.400 3.400 0 0 1 4.800 4.800l-8.500 8.500a1.700 1.700 0 0 1-2.400-2.400l7.800-7.800"],
    up:["M12 19V5m-6 6 6-6 6 6"],
    down:["M12 5v14m6-6-6 6-6-6"],
    more:["M6 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0M13 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0M20 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0"],
    refresh:["M20 10a8 8 0 1 0 0 5m0-11v6h-6"],
    open:["m6 9 6 6 6-6"],
    warning:["M12 4 2.500 20h19zM12 10v4m0 2.500v.5"],
    menu:["M4 7h16M4 12h16M4 17h16"],
};
/** Drawn for CCC. They must not look like the logos of these products, whose owners allow nobody else to use or imitate them. */
const tools: Record<string,string[]> = {
    // A quill.
    claude:["M4 20 14.500 9.500M20 4C11 4 7 8.500 7 17c8.500 0 13-4 13-13z"],
    // A bound book, which is what the word means.
    codex:["M19 16.500V3.500H7.500A2.500 2.500 0 0 0 5 6v12.500M19 16.500H7a2 2 0 0 0 0 4H19zM9.500 8h5.500"],
    // A balloon.
    antigravity:["M18.500 9c0 3.800-3.500 7-6.500 7s-6.500-3.200-6.500-7a6.500 6.500 0 0 1 13 0z","M12 16c0 2-2.500 1.500-2.500 3.200s2.500 1.300 2.500 3.300"],
    // The sign of the twins.
    gemini:["M5 4c4.500 2 9.500 2 14 0M5 20c4.500-2 9.500-2 14 0M9 5.500v13M15 5.500v13"],
    // Code.
    opencode:["m8 7-5 5 5 5M16 7l5 5-5 5M13.500 5l-3 14"],
    shell:paths.prompt,
    plugin:paths.plugin,
};
/** For icons of one screen, so that the first view does not carry them. */
export const addIcons = (more: Record<string,string[]>) => void Object.assign(paths,more);
/** Drawn in the color of the text around it, and silent for screen readers. */
export const icon = (name: string) => draw(paths[name === "files" ? "folder" : name] ?? paths.dashboard);
/** The mark of a tool, in its color. One that a plugin brings has the mark of plugins. The name of the tool stands beside it or in the tip of the row. */
export function toolIcon(tool: string) {
    const id = Object.hasOwn(tools,tool) ? tool : "plugin", mark = document.createElement("i");
    mark.className = "logo " + id;
    mark.setAttribute("aria-hidden","true");
    mark.append(draw(tools[id]));
    return mark;
}
function draw(lines: string[]) {
    const space = "http://www.w3.org/2000/svg", svg = document.createElementNS(space,"svg");
    for (const [key,value] of Object.entries({class:"glyph",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":"1.7",
        "aria-hidden":"true"})) svg.setAttribute(key,value);
    for (const d of lines) {
        const path = document.createElementNS(space,"path");
        path.setAttribute("d",d);
        svg.append(path);
    }
    return svg;
}
