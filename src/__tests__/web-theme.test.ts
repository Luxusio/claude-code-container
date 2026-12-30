import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { pageHtml, themeScript } from "../web/presentation/page.js";

const web = join(import.meta.dirname,"../../web");
const files = new Map(readdirSync(web,{recursive:true,encoding:"utf8"}).map(f => f.split("\\").join("/")).filter(f => /\.(ts|css)$/.test(f))
    .map(f => [f,readFileSync(join(web,f),"utf8")]));
const bare = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g,"");
type Tokens = Map<string,string>;
const read = (text: string): Tokens => new Map([...text.matchAll(/--([a-z0-9-]+):([^;}]+)/g)].map(([,name,value]) => [name,value]));
/** The second one has the colors that the first view does not need. */
const tokenFiles = ["ui/tokens/tokens.css","ui/tokens/work-tokens.css"];
const valuesIn = (file: string) => [/:root,\.theme-dark\{([^}]*)\}/,/:root\[data-theme=light\]\{([^}]*)\}/]
    .map(block => read(block.exec(bare(files.get(file)!))?.[1] ?? ""));
const work = valuesIn(tokenFiles[1])[0];
const [dark,light] = [0,1].map(n => new Map(tokenFiles.flatMap(file => [...valuesIn(file)[n]])));
const isColor = (value: string) => value.startsWith("#");
const themes = [["dark",dark],["light",light]] as const;

type Rgba = [number,number,number,number];
function rgba(hex: string): Rgba {
    const digits = hex.slice(1), full = digits.length < 6 ? [...digits].map(d => d + d).join("") : digits;
    const [r,g,b,a = 255] = full.match(/../g)!.map(part => parseInt(part,16));
    return [r,g,b,a / 255];
}
/** What is seen of a color that lets something through. */
const over = ([r,g,b,a]: Rgba, below: Rgba): Rgba => [r * a + below[0] * (1 - a),g * a + below[1] * (1 - a),b * a + below[2] * (1 - a),1];
function brightness([r,g,b]: Rgba) {
    const [x,y,z] = [r,g,b].map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * x + 0.7152 * y + 0.0722 * z;
}
/** WCAG 2.2. `layers` lie above each other, the lowest first. */
function contrast(front: string, ...layers: string[]) {
    const behind = layers.map(rgba).reduce((below,layer) => over(layer,below)), seen = over(rgba(front),behind);
    const [low,high] = [brightness(seen),brightness(behind)].sort((a,b) => a - b);
    return (high + 0.05) / (low + 0.05);
}

/** Names under which the page of a plugin gets some of these colors, see web/plugins/frame.ts. */
const forFrames = new Set([...(/const colors = \[([^\]]*)\]/.exec(files.get("plugins/frame.ts")!)?.[1] ?? "").matchAll(/"([^"]+)"/g)]
    .map(([,name]) => "ccc-" + name));

/** Where text and controls of any panel can lie. A pointer or a selection lies above it. */
const surfaces = ["bg","bg-side","bg-bar","bg-raised","bg-field","bg-group","group","wall","tile"].flatMap(s => [[s],[s,"hover"],[s,"active"],[s,"chip"],[s,"ground"]])
    .concat([["bg","ground","chip"],["tile","tile-fill"],["bg-filter"],["bg-code"],["tab"],["tab-shown"],["thumb"]]);
/** Rules that name both colors. The same rule in code, a style sheet or a string. */
function pairs(text: string) {
    const found: [string,string][] = [], alone: string[] = [];
    for (const [,rule] of bare(text).matchAll(/\{([^{}]*)\}/g)) {
        const front = /(?:^|[;\s])color:\s*"?var\(--([a-z0-9-]+)/.exec(rule)?.[1];
        const back = /(?:^|[;\s])background(?:-?[cC]olor)?:\s*"?var\(--([a-z0-9-]+)/.exec(rule)?.[1];
        if (front && back) found.push([front,back]); else if (front) alone.push(front);
    }
    return {found,alone};
}
/** Colors that are only used on one ground, written in another rule. */
const grounds: Record<string,string[][]> = {
    "on-main":[["main"],["main-hover"],["green"],["yellow"]],"on-danger":[["danger"],["danger-hover"]],"on-alert":[["alert"]],
    "on-diff-added":[["diff-added"],["bg-raised"],["bg-code"]],"on-diff-removed":[["diff-removed"],["bg-raised"],["bg-code"]],
    "editor-text":[["bg"],["editor-selected"]],
};
/** [front, ground, least]. Text that a library draws, and everything that is no text. */
const others: [string,string[],number][] = [
    ...["terminal-text"].flatMap((c): [string,string[],number][] => [[c,["terminal"],4.5],[c,["terminal-selection"],4.5]]),
    ...["keyword","name","function","constant","type","operator","comment","string"].flatMap(c =>
        // The current line, the same word elsewhere, and what is selected.
        [["bg"],["bg","hover"],["bg","chip"],["bg","hover","chip"],["editor-selected"],["editor-selected","hover"]]
            .map((g): [string,string[],number] => ["code-" + c,g,4.5])),
    // The letter of the author on the circle of a commit.
    ...[1,2,3,4,5,6,7,8].map((n): [string,string[],number] => ["bg",["lane-" + n],4.5]),
    ["red",["editor-selected"],4.5],["terminal-cursor",["terminal"],3],
    // Names of branches and tags stand in the row of their commit.
    ...[1,2,3,4].flatMap(n => [["group"],["group","hover"],["selected"]].map((g): [string,string[],number] => ["lane-" + n,g,4.5])),
    ...[5,6,7,8].flatMap(n => [["group"],["selected"]].map((g): [string,string[],number] => ["lane-" + n,g,3])),
    ...["text","text-soft","muted","text-strong"].map((c): [string,string[],number] => [c,["selected"],4.5]),
    // Notices of every kind, also with a second line, a code and a button that the pointer is on.
    ...["text","text-soft","muted","yellow"].flatMap(c => ["bg","bg-side","bg-bar","bg-raised","group"]
        .map((g): [string,string[],number] => [c,[g,"yellow-soft"],4.5])),
    ...["alert","info"].flatMap(g => [[g],[g,"hover"]].map((on): [string,string[],number] => ["text",on,4.5])),
    ["on-alert",["alert","hover"],4.5],["muted",["info"],4.5],["text-soft",["info"],4.5],
    // The side of a field, a button and a switch, the ring around what has the focus, and dots that say a state.
    ...["border-field","border-control","focus","off","green","yellow","red","blue"].flatMap(c =>
        ["bg","bg-side","bg-bar","bg-raised","group"].map((g): [string,string[],number] => [c,[g],3])),
    // A button in a notice, also in one that lies above the page.
    ...[["alert"],["info"],["bg","yellow-soft"],["bg-raised","yellow-soft"]].map((g): [string,string[],number] => ["border-control",g,3]),
    // A dot in a row that is chosen or under the pointer.
    ...["off","green","yellow","red","blue"].flatMap(c => ["hover","active"].map((g): [string,string[],number] => [c,["bg-side",g],3])),
    // The ring inside of a chosen row, tab or button.
    ...[["selected"],["bg","active"],["bg-side","active"],["bg-raised","active"],["group","yellow-soft"],["alert"],["info"]]
        .map((g): [string,string[],number] => ["focus",g,3]),
    // Search in the editor.
    ["text-strong",["match"],4.5],["on-main",["yellow"],4.5],["yellow",["match"],3],
    ["border-field",["bg-field"],3],["border-field",["bg-code"],3],["focus",["bg-code"],3],["focus",["tab-shown"],3],["focus",["terminal"],3],
    ["knob",["off"],3],["on-main",["green"],3],["meter-fill",["meter"],3],["yellow",["meter"],3],
    // Filled buttons, the line below a chosen tab, and the lines of the session relations.
    ...["main","danger","talks","uses"].flatMap(c => ["bg","bg-side","bg-bar","bg-raised","group"].map((g): [string,string[],number] => [c,[g],3])),
    ["red",["alert"],3],
    // How much is done, on a tile of 홈, and the white icon of each tile.
    ["ring",["tile","tile-fill"],3],...["blue","green","orange","purple","teal","pink"].map((c): [string,string[],number] => ["on-tint",["tint-" + c],3]),
    ...["focus","red","off","main"].flatMap(c => [["wall"],["tile"]].map((g): [string,string[],number] => [c,g,3])),
];

it("every color has a value in both themes", () => {
    const names = (tokens: Tokens) => [...tokens].filter(([,value]) => /#[0-9a-f]{3,8}/.test(value)).map(([name]) => name).sort();
    expect(names(dark).length).toBeGreaterThan(60);
    expect(names(light)).toEqual(names(dark));
    const used = new Set([...files.values()].flatMap(text => [...bare(text).matchAll(/var\(--([a-z0-9-]+)\)/g)].map(([,name]) => name)));
    const unknown = [...used].filter(name => !dark.has(name) && !forFrames.has(name)
        && ![...files.values()].some(text => text.includes("--" + name + ":") || text.includes(`"--${name}"`)));
    expect(unknown).toEqual([]);
});

it.each(themes)("text has a contrast of 4.5 and controls of 3 in the %s theme", (_name,tokens) => {
    const low: string[] = [];
    const check = (front: string, ground: string[], least: number) => {
        const [color,...layers] = [front,...ground].map(name => tokens.get(name) ?? "");
        // Not a color of this page, for example `inherit`.
        if (![color,...layers].every(isColor)) return low.push([front,...ground].join(" ") + " has no value");
        const value = contrast(color,...layers);
        if (value < least) low.push(`${front} on ${ground.join(" + ")}: ${value.toFixed(2)} < ${least}`);
    };
    const all = [...files].filter(([file]) => !tokenFiles.includes(file)).map(([,text]) => pairs(text));
    expect(all.flatMap(p => p.found).length).toBeGreaterThan(10);
    for (const [front,back] of all.flatMap(p => p.found)) {
        const through = rgba(tokens.get(back) ?? "#000")[3] < 1;
        for (const ground of through ? [["bg",back],["bg-side",back],["bg-raised",back]] : [[back]]) check(front,ground,4.5);
    }
    for (const front of new Set(all.flatMap(p => p.alone).map(name => forFrames.has(name) ? name.slice(4) : name))) {
        const only = grounds[front] ?? (/^(code|lane|on)-/.test(front) ? [] : front === "text-side" ? [["bg-side"],["bg-side","active"]] : surfaces);
        for (const ground of only) check(front,ground,4.5);
    }
    for (const [front,ground,least] of others) check(front,ground,least);
    expect([...new Set(low)]).toEqual([]);
});

/** Panels that stay dark, with everything they are made of. */
const staying = [...(/staysDark[^[]*\[([^\]]*)\]/.exec(files.get("app/panels.ts")!)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(([,id]) => id);
const paints = new RegExp("^(?:-webkit-)?(?:(?:background|border|outline|text-decoration|column-rule)(?:-[a-z]+)*|color|fill|stroke"
    + "|(?:box|text)-shadow|(?:accent|caret|stop|flood)-color|--dv-[a-z-]*color)$");
const measures = /^border-spacing$|-(?:radius|width|style|offset)$|^background-(?:size|position|repeat)$/;
/** Words of these properties that are no color. Everything else that is no token is a color of its own. */
const plainWords = new Set(["none","transparent","inherit","currentcolor","solid","dashed","dotted","inset","collapse",
    "in","srgb","color-mix","linear-gradient","conic-gradient","important","auto","underline","line-through","px","vmax","em","rem","deg"]);
interface Paint { file: string; property: string; value: string }
/** What is painted: declarations of style sheets, also of those in code, and properties and attributes that code sets to a text. */
const paintsOf = (file: string, text: string): Paint[] => {
    const found: Paint[] = [];
    const add = (property: string, value: string) => {
        const name = property.replace(/(?<!^)[A-Z]/g,c => "-" + c.toLowerCase());
        if (paints.test(name) && !measures.test(name)) found.push({file,property:name,value});
    };
    const sheet = (css: string) => {
        // Also the declarations of a rule that has other rules inside. Only what looks like a declaration counts.
        for (const line of bare(css).split(/[{};]/)) {
            const [,property,value] = /^\s*(-{0,2}[a-z][a-z-]*)\s*:([^]*)$/.exec(line) ?? [];
            if (property) add(property,value);
        }
    };
    if (file.endsWith(".css")) { sheet(text); return found; }
    const visit = (node: ts.Node): void => {
        const literal = (at: ts.Node | undefined) => at && ts.isStringLiteralLike(at) ? at.text : undefined;
        /** Every text that the expression can become. */
        const literals = (at: ts.Expression): string[] => {
            if (ts.isStringLiteralLike(at)) return [at.text];
            if (ts.isParenthesizedExpression(at)) return literals(at.expression);
            if (ts.isConditionalExpression(at)) return [...literals(at.whenTrue),...literals(at.whenFalse)];
            if (!ts.isBinaryExpression(at)) return [];
            const {kind} = at.operatorToken;
            if (kind === ts.SyntaxKind.AmpersandAmpersandToken) return literals(at.right);
            const either = kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken;
            return either ? [...literals(at.left),...literals(at.right)] : [];
        };
        if (ts.isPropertyAssignment(node) && !ts.isComputedPropertyName(node.name)) {
            for (const value of literals(node.initializer)) add(node.name.text,value);
        }
        // element.style.color = "…", element.setAttribute("fill","…") and element.style.setProperty("color","…")
        if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
            const {expression,name} = node.left;
            if (/\.style$|^(?:context|ctx)$/.test(expression.getText())) for (const value of literals(node.right)) add(name.text,value);
        }
        if (ts.isCallExpression(node) && /\.(?:setAttribute|setProperty)$/.test(node.expression.getText())) {
            const [first,second] = node.arguments, name = literal(first);
            if (name !== undefined && second) for (const value of literals(second)) add(name,value);
        }
        const css = ts.isStringLiteralLike(node) ? node.text
            : ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map(s => "0" + s.literal.text).join("") : "";
        if (/\{[^{}]*:[^{}]*\}/.test(css)) sheet(css);
        ts.forEachChild(node,visit);
    };
    visit(ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true));
    return found;
};
const ownColors = ({value}: Paint) => {
    const rest = value.replace(/var\(--[a-z0-9-]+\)/g," ");
    const words = rest.replace(/#[0-9a-f]+/gi," ").match(/[a-z][a-z-]*/gi) ?? [];
    return [...rest.match(/#[0-9a-f]+/gi) ?? [],...words.filter(word => !plainWords.has(word.toLowerCase()))];
};
const entries = [...(files.get("app/panels.ts")! + files.get("app/workspace.ts")!).matchAll(/id:"([^"]+)".*?import\("\.\.\/([^"]+)"\)/g)];
const painted = () => {
    const apart = new Set(entries.filter(([,id]) => staying.includes(id)).flatMap(([,,path]) => madeOf(path + ".ts")));
    return [...files].filter(([file]) => !tokenFiles.includes(file) && !apart.has(file)).flatMap(([file,text]) => paintsOf(file,text));
};

it("finds a color that is no token, wherever it is written", () => {
    const own = (file: string, text: string) => paintsOf(file,text).flatMap(ownColors);
    const sheet = ".a{color:var(--text);border:1px solid #abc;.in{fill:pink}}.b{background:rgb(1 2 3)}@media print{.c{outline-color:tomato}}";
    expect(own("a.css",sheet)).toEqual(["#abc","pink","rgb","tomato"]);
    const code = "h({color:\"red\"}); e.style.background = \"#fff\"; e.setAttribute(\"fill\",\"white\"); const css = `.a{${x};color:navy}`;";
    expect(own("a.ts",code)).toEqual(["red","#fff","white","navy"]);
    const chosen = "e.style.color = on ? \"red\" : \"green\"; h({color:on ? \"tomato\" : (off && \"navy\")}); "
        + "e.setAttribute(\"fill\",own || \"white\"); e.style.setProperty(\"color\",own ?? \"pink\"); e.style.fill = on === \"no\" ? \"var(--text)\" : \"none\";";
    expect(own("a.ts",chosen)).toEqual(["red","green","tomato","navy","white","pink"]);
    const none = ".a{color:inherit;border:0;box-shadow:inset 0 -2px var(--focus);background:none!important;border-radius:var(--radius)}";
    expect(own("a.css",none)).toEqual([]);
});

it("every color of the page, its parts and its panels is a token", () => {
    const all = painted();
    // The check is worth nothing if it does not find the parts.
    expect([...new Set(all.map(p => p.file))]).toEqual(expect.arrayContaining(["app/app.css","app/activity.css","app/screen.css","app/settings.css",
        "sessions/create.css","sessions/parts/session.css","messages/panel.css","automation/panel.css","inbox/parts/notice.css","ui/atoms/atoms.css",
        "ui/molecules/molecules.css","ui/organisms/dialog.css","git/panel.css","editor.ts"]));
    // Where the system gives the colors there are only its own, and nowhere else.
    const system = "ui/contrast.css", given = new Set(["Canvas","CanvasText","ButtonText","GrayText","Highlight","HighlightText","Mark","MarkText"]);
    expect(all.flatMap(p => ownColors(p).filter(color => p.file !== system || !given.has(color)).map(color => `${p.file} ${p.property}: ${color}`))).toEqual([]);
    expect(readFileSync(join(import.meta.dirname,"../../web",system),"utf8").replace(/\/\*[\s\S]*?\*\//g,"").trim()).toMatch(/^@media\(forced-colors:active\)\{(?:[^{}]*\{[^{}]*\})*\s*\}$/);
    // A mixed color has a contrast that no pair of tokens shows. It may only shine around something.
    expect(all.filter(p => p.value.includes("color-mix") && p.property !== "box-shadow")).toEqual([]);
});

/** Lines and grounds that only decorate, so they need no contrast. Never the only sign of a control or a state. */
const decorative = new Set(["border","border-side","border-faint","border-strong","yellow-line","alert-line","info-line","divider","backdrop","diff-none",
    "shadow","shadow-small","shadow-side","shadow-thumb","tile-line","tile-shadow",/* how much is done, no color */ "part",
    // Seen only by whoever asks the system for more contrast, see the edge of every button and field below.
    "edge","edge-field"]);
it("every color that is painted is checked for its contrast or known to decorate only", () => {
    const measured = new Set([...others.flatMap(([front,ground]) => [front,...ground]),...surfaces.flat(),
        ...Object.values(grounds).flat(2)]);
    const paired = new Set([...files.values()].flatMap(text => pairs(text).found.flat()));
    // The other colors of text are checked on every surface.
    const onlyNamed = /^(?:code|lane|on)-/;
    const unknown = painted().flatMap(p => [...p.value.matchAll(/var\(--([a-z0-9-]+)\)/g)].map(([,name]) => ({...p,name})))
        .filter(({name}) => !measured.has(name) && !paired.has(name) && !(name in grounds))
        .filter(({property,name}) => property === "color" ? onlyNamed.test(name) || decorative.has(name) : !decorative.has(name));
    expect(unknown.map(({file,property,name}) => `${file} ${property}: ${name}`)).toEqual([]);
});

it("an area that uses colors outside of the first view brings them along", () => {
    const area = (file: string) => file.split("/")[0];
    const imports = /import "\.{1,2}\/ui\/tokens\/work-tokens\.css"/;
    const brings = new Set([...files].filter(([,text]) => imports.test(text)).map(([file]) => area(file)));
    const names = (text: string) => [...bare(text).matchAll(/--([a-z0-9-]+)/g)].map(([,name]) => name);
    const uses = [...files].filter(([file,text]) => !tokenFiles.includes(file) && names(text).some(name => work.has(name)));
    expect(uses.length).toBeGreaterThan(4);
    expect(uses.map(([file]) => file).filter(file => !brings.has(area(file)))).toEqual([]);
    const both = tokenFiles.map(file => [...valuesIn(file)[0].keys()]);
    expect(both[0].filter(name => both[1].includes(name)),"one place for each color").toEqual([]);
});

/** Every rule with its selector. A nested rule comes without the selector around it. */
const rules = [...files].filter(([file]) => !tokenFiles.includes(file))
    .flatMap(([file,text]) => [...bare(text).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([,selector,rule]) => ({file,selector:selector.trim(),rule})));
/** The ground of a filled button. Colors that are no token are only in panels that stay dark. */
const solid = (tokens: Tokens, value: string | undefined) => {
    if (tokens === light && !value?.startsWith("--")) return undefined;
    const color = value?.startsWith("--") ? tokens.get(value.slice(2)) : value;
    return color && isColor(color) && rgba(color)[3] === 1 ? color : undefined;
};

it.each(themes)("the ring of the focus is not drawn inside of a filled button without contrast in the %s theme", (_name,tokens) => {
    const filled = rules.flatMap(({file,selector,rule}) => {
        const back = solid(tokens,/(?:^|[;\s])background:(?:var\()?(--[a-z0-9-]+|#[0-9a-f]+)/.exec(rule)?.[1]);
        if (!back || contrast(tokens.get("focus")!,back) >= 3) return [];
        return selector.split(",").flatMap(part => /\.((?:[a-z]+-)?(?:primary|main|danger))$/.exec(part)?.[1] ?? []).map(name => ({file,name}));
    });
    expect(filled.map(f => f.file)).toEqual(expect.arrayContaining(["ui/atoms/atoms.css"]));
    const inside = filled.filter(({file,name}) => !rules.some(r => r.file === file && r.selector.includes(":focus-visible")
        && /outline-offset:[1-9]/.test(r.rule)
        // One rule for all of the file, or one that names this button.
        && (r.selector.includes("." + name) || /^\.[a-z-]+ :focus-visible/.test(r.selector) || r.selector.includes(".ui-button"))));
    expect(inside).toEqual([]);
});

/** The thin line around a button and a field is a hint beside its place and text. Whoever asks the system for more contrast sees a strong one. */
const edgeLines = new Map([...(/@media\(prefers-contrast:more\)\{:root:root:root,\.theme-dark\{([^}]*)\}/.exec(bare(files.get(tokenFiles[0])!))?.[1] ?? "")
    .matchAll(/--(edge[a-z-]*):var\(--([a-z-]+)\)/g)].map(([,name,line]) => [name,line]));
it.each(themes)("the edge of every button and field has a contrast of 3 in the %s theme once more contrast is wanted", (_name,tokens) => {
    expect([...edgeLines.keys()].sort()).toEqual([...tokens.keys()].filter(name => name.startsWith("edge")).concat(tokens === light ? ["edge"] : []).sort());
    const control = /(?:^|[ (,>])(?:button|input|select|textarea)|\.(?:ui-button|ui-input|plain|filter)$/;
    const edges = rules.filter(({selector}) => control.test(selector) && !/disabled/.test(selector))
        .flatMap(({file,selector,rule}) => [...rule.matchAll(/(?:^|[;\s])border:[^;]*var\(--([a-z0-9-]+)\)/g)].map(([,name]) => ({file,selector,color:edgeLines.get(name) ?? name})));
    expect(edges.map(e => e.file)).toEqual(expect.arrayContaining(["app/app.css","ui/atoms/atoms.css"]));
    const low = edges.filter(({color}) => ["bg","bg-side","bg-bar","bg-raised","group"].some(g => contrast(tokens.get(color)!,tokens.get(g)!) < 3));
    expect(low).toEqual([]);
});

/** Something is still seen, but less than its color says. */
const fades = (rule: string) => [...rule.matchAll(/(?:^|[;\s])opacity:\s*([\d.]+)(%?)/g)]
    .map(([,value,percent]) => Number(value) / (percent ? 100 : 1)).some(value => value > 0 && value < 1);
it("finds what is faded, however it is written", () => {
    expect(["opacity:.5","color:red;opacity:0.5","opacity: .5","opacity:50%","color:red; opacity: 7.5%"].filter(rule => !fades(rule))).toEqual([]);
    expect(["opacity:0","opacity:1","opacity:100%","opacity:0%","fill-opacity:1"].filter(fades)).toEqual([]);
});

it("nothing that is to be read or that says something is faded", () => {
    // Opacity takes contrast away that no pair of tokens shows. Allowed for what cannot be used now, what moves, and what is put out of sight.
    const allowed = /disabled|aria-busy|\[inert\]|dash-moving|data-drop|\.picked \.edge:not\(\.near\)|^50%/;
    const faded = rules.filter(r => fades(r.rule) && !allowed.test(r.selector)).map(r => r.file + " " + r.selector);
    expect(faded).toEqual([]);
});

it("a box of the session relations always has a fill, as it takes no clicks without one", () => {
    const boxes = rules.filter(r => r.file === "graph/draw.css" && / rect$/.test(r.selector));
    expect(boxes.length).toBeGreaterThan(3);
    expect(boxes.filter(r => /(?:^|;)fill:(?:none|transparent)/.test(r.rule)).map(r => r.selector)).toEqual([]);
});

it("the editor names the colors of the search itself", () => {
    // Otherwise the library draws edges of its own there, which no check here sees.
    const text = files.get("editor.ts")!;
    for (const [part,color] of [["cm-textfield","border-field"],["cm-button","border-control"],["cm-panels","bg-bar"]])
        expect(text).toMatch(new RegExp(`"\\.${part}":\\{[^}]*var\\(--${color}\\)`));
    // The colors of the code are no longer readable on a match, so the words inside of it take one color as well.
    const rule = (selector: string) => text.split("\n").find(line => line.trim().startsWith(`"${selector}":`)) ?? "";
    expect(rule(".cm-searchMatch, .cm-searchMatch span")).toMatch(/--match\).*color:"var\(--text-strong/);
    expect(rule(".cm-searchMatch.cm-searchMatch-selected, .cm-searchMatch.cm-searchMatch-selected span")).toMatch(/--yellow\).*color:"var\(--on-main/);
});

it("the search of the sidebar shows the ring of the focus around its frame", () => {
    // Its input fills only a part of the frame, so it has no ring of its own.
    const focused = rules.filter(r => r.file === "app/app.css" && r.selector === ".filter:focus-within").map(r => r.rule).join(";");
    expect(focused).toMatch(/outline:2px solid var\(--focus\)/);
});

it("hints in empty fields have a color of the theme on the whole page", () => {
    // Without a rule the browser draws the same grey in both themes, and no color here says so.
    const hints = rules.filter(r => r.selector.includes("::placeholder"));
    expect(hints.find(r => r.file === "app/app.css" && r.selector === "::placeholder")?.rule).toBe("color:var(--muted);opacity:1");
    expect(hints.filter(r => !/(?:^|;)color:var\(--/.test(r.rule))).toEqual([]);
});

it("the editor has Korean words for all that its libraries say", () => {
    const text = files.get("editor.ts")!, own = /EditorState\.phrases\.of\(\{([\s\S]*?)\}\)/.exec(text)?.[1] ?? "";
    const known = new Map([...own.matchAll(/"([^"]+)":"([^"]+)"/g)].map(([,from,to]) => [from,to]));
    const said = ["autocomplete","commands","language","lint","search","view"].flatMap(name => {
        const source = readFileSync(join(web,"../node_modules/@codemirror",name,"dist/index.js"),"utf8");
        return [...source.matchAll(/\bphrase\(([^()]*)\)/g)].flatMap(([,inside]) => [...inside.matchAll(/"([^"]+)"/g)].map(([,word]) => word));
    });
    expect(said).toEqual(expect.arrayContaining(["Find","replace all","Go to line","Fold line"]));
    expect([...new Set(said)].filter(word => !/[가-힣]/.test(known.get(word) ?? ""))).toEqual([]);
});

it("knows the contrast of WCAG", () => {
    expect(contrast("#000","#fff")).toBeCloseTo(21);
    expect(contrast("#777","#fff")).toBeCloseTo(4.48,2);
    expect(contrast("#ffffff80","#000")).toBeCloseTo(contrast("#808080","#000"),0);
});

/** Everything a panel is made of, without the page and the shared parts. */
function madeOf(start: string) {
    const seen = new Set<string>(), visit = (file: string) => {
        if (seen.has(file) || /^(app|ui)\//.test(file)) return;
        seen.add(file);
        if (!file.endsWith(".ts")) return;
        for (const {fileName} of ts.preProcessFile(files.get(file)!).importedFiles) {
            if (!fileName.startsWith(".")) continue;
            const path = join(dirname(file),fileName).split("\\").join("/"), found = [path + ".ts",path + "/index.ts",path].find(p => files.has(p));
            if (found) visit(found);
        }
    };
    visit(start);
    return [...seen];
}
it("a panel with colors of its own stays dark, and no other one does", () => {
    const own = entries.filter(([,,path]) => madeOf(path + ".ts").some(file => /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/i.test(bare(files.get(file)!))))
        .map(([,id]) => id);
    // The check is worth nothing if it does not find the panels.
    for (const id of ["git","inbox","editor","terminal"]) expect(entries.map(e => e[1])).toContain(id);
    expect(staying.filter(id => !own.includes(id)),
        "has only tokens now: take it off `staysDark` in web/app/panels.ts and look at it in the light theme").toEqual([]);
    expect(own.filter(id => !staying.includes(id)),"has colors of its own, which the light theme does not change: use tokens").toEqual([]);
});

/** The parts of a browser that the theme uses. */
function browser(saved: string | null, bright: boolean) {
    const store = new Map(saved === null ? [] : [["ccc-theme",saved]]);
    const media = Object.assign(new EventTarget(),{matches:bright}), page = new EventTarget(), dataset: Record<string,string> = {};
    const localStorage = {getItem:(n: string) => store.get(n) ?? null,
        setItem:(n: string, v: string) => void store.set(n,v),removeItem:(n: string) => void store.delete(n)};
    return {store,media,page,dataset,globals:{document:{documentElement:{dataset}},matchMedia:() => media,localStorage,window:page}};
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
async function start(made: ReturnType<typeof browser>) {
    for (const [name,value] of Object.entries(made.globals)) vi.stubGlobal(name,value);
    const page = await import("../../web/app/theme.js");
    page.startTheme();
    return page;
}

it.each([[null,true,"light"],[null,false,"dark"],["dark",true,"dark"],["light",false,"light"],["odd",true,"light"]])(
    "saved %s, bright system %s: %s before the first paint and afterwards", async (saved,bright,expected) => {
        const made = browser(saved,bright);
        runInNewContext(themeScript,made.globals);
        expect(made.dataset.theme).toBe(expected);
        const {theme} = await start(made);
        expect(theme()).toBe(expected);
    });

it("sets the theme before the style sheet is there, with the nonce of the page", () => {
    const html = pageHtml("k","n0","b",new Map([["app.js","x"],["app.css","y"]]));
    const script = html.indexOf(`<script nonce="n0">${themeScript}</script>`);
    expect(script).toBeGreaterThan(0);
    expect(script).toBeLessThan(html.indexOf("rel=\"stylesheet\""));
});

it("works in a browser that keeps nothing", async () => {
    const made = browser(null,true), refuse = () => { throw new Error("SecurityError"); };
    Object.assign(made.globals.localStorage,{getItem:refuse,setItem:refuse,removeItem:refuse});
    runInNewContext(themeScript,made.globals);
    expect(made.dataset.theme).toBe("light");
    const {chooseTheme,themeKept} = await start(made);
    expect(themeKept()).toBe(true);
    chooseTheme("dark");
    expect([made.dataset.theme,themeKept()]).toEqual(["dark",false]);
});

it("knows at any time whether the browser keeps the choice", async () => {
    const made = browser("light",true), {chooseTheme,themeKept} = await start(made);
    made.globals.localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
    chooseTheme("dark");
    expect([themeKept(),themeKept()]).toEqual([false,false]);
    chooseTheme("light");
    expect(themeKept(),"the next page opens with it").toBe(true);
    chooseTheme("dark");
    made.store.set("ccc-theme","dark");
    made.page.dispatchEvent(Object.assign(new Event("storage"),{key:"ccc-theme"}));
    expect(themeKept()).toBe(true);
});

it("follows the choice, the system and another tab, and tells who draws by itself", async () => {
    const made = browser(null,false), {chooseTheme,onTheme,themeChoice} = await start(made), told = vi.fn(() => made.dataset.theme);
    const stop = onTheme(told);
    chooseTheme("light");
    expect([made.dataset.theme,made.store.get("ccc-theme"),told.mock.results.at(-1)?.value]).toEqual(["light","light","light"]);
    chooseTheme("system");
    expect([made.dataset.theme,made.store.size]).toEqual(["dark",0]);
    made.media.matches = true;
    made.media.dispatchEvent(new Event("change"));
    expect(told.mock.results.at(-1)?.value).toBe("light");
    made.store.set("ccc-theme","dark");
    made.page.dispatchEvent(Object.assign(new Event("storage"),{key:"ccc-theme"}));
    expect([made.dataset.theme,themeChoice()]).toEqual(["dark","dark"]);
    const before = told.mock.calls.length;
    stop();
    chooseTheme("light");
    expect(told).toHaveBeenCalledTimes(before);
});

it("uses outline instead of box-shadow on .item-write>div:focus-within for forced-colors visibility (Step 4 P2B-8)", () => {
    const css = files.get("tasks/item.css")!;
    expect(css).toContain(".item-write>div:focus-within{outline:2px solid var(--focus)");
});

it("uses inset outline instead of clipped box-shadow on live focus rings (Pass 10 live #4)", () => {
    const css = files.get("live/panel.css")!;
    expect(css).toContain(".live-screen:focus-within canvas{outline:2px solid var(--focus);outline-offset:-2px}");
    expect(css).toContain(".live-write>div:focus-within{outline:2px solid var(--focus);outline-offset:-2px}");
});
