const paths: Record<string,string[]> = {
    brand:["M20 7 12 2 3 7v10l9 5 8-5M20 12l-8-5-5 3v4l5 3 5-3"],
    search:["M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0","m15 15 6 6"],
    tasks:["M4 6l1.5 1.5L8 5M11 6h9M4 12l1.5 1.5L8 11M11 12h9M4 18l1.5 1.5L8 17M11 18h9"],
    home:["M3 11 12 3l9 8M5 9.500V20h5v-6h4v6h5V9.500"],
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
    minus:["M5 12h14"],
    fit:["M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"],
    undo:["M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-4"],
    redo:["m16 5 4 4-4 4m4-4H10a5 5 0 0 0 0 10h4"],
    bell:["M6 16V10a6 6 0 0 1 12 0v6l2 2H4zM10 21h4"],
    edit:["m4 16 12-12 4 4L8 20H4zM14 6l4 4"],
    close:["m6 6 12 12M18 6 6 18"],
    usage:["M3 4v16h18M8 16v-5m5 5V5m5 11V8"],
    messages:["M4 5h16v11H10l-5 4v-4H4z"],
    extension:["M9 4h6v5h5v6h-5v5H9v-5H4V9h5z"],
    up:["M12 19V5m-6 6 6-6 6 6"],
    down:["M12 5v14m6-6-6 6-6-6"],
    check:["m5 12.500 4.500 4.500L19 7.500"],
    computer:["M5 5h14v10H5zM2.500 19h19"],
    cloud:["M7 18a4.500 4.500 0 0 1-.500-9A6 6 0 0 1 18 10.500a3.800 3.800 0 0 1-.500 7.500z"],
    tag:["M3 4v8l9 9 8-8-9-9zM7.500 8.500h.010"],
    stash:["M4 9h16v11H4zM3 5h18v4H3zM12 12v5m2.500-2.500L12 17l-2.500-2.500"],
    pop:["M4 9h16v11H4zM3 5h18v4H3zM12 17v-5m-2.500 2.500L12 12l2.500 2.500"],
    expand:["M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"],
    shrink:["M20 10h-6V4m0 6 7-7M4 14h6v6m0-6-7 7"],
    more:["M6 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0M13 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0M20 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0"],
    point:["M6 4h12v16l-6-4-6 4z"],
    refresh:["M20 10a8 8 0 1 0 0 5m0-11v6h-6"],
    open:["m6 9 6 6 6-6"],
    closed:["m9 6 6 6-6 6"],
    tree:["M4 4v13h6M4 9h6","M13 6h8v5h-8zM13 14h8v5h-8z"],
    renamed:["M4 12h15m-6-6 6 6-6 6"],
    warning:["M12 4 2.500 20h19zM12 10v4m0 2.500v.5"],
    menu:["M4 7h16M4 12h16M4 17h16"],
};
/** Drawn in the color of the text around it, and silent for screen readers. */
export function icon(name: string) {
    const space = "http://www.w3.org/2000/svg", svg = document.createElementNS(space,"svg");
    for (const [key,value] of Object.entries({class:"glyph",viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":"1.7",
        "aria-hidden":"true"})) svg.setAttribute(key,value);
    for (const d of paths[name === "files" ? "folder" : name] ?? paths.dashboard) {
        const path = document.createElementNS(space,"path");
        path.setAttribute("d",d);
        svg.append(path);
    }
    return svg;
}
