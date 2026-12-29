import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { kindOf } from "../failure/domain/index.js";
import { panels } from "../../web/app/panels.js";

const web = join(import.meta.dirname,"../../web");

type Files = Map<string,string>;
const all: Files = new Map(readdirSync(web,
    {recursive:true,encoding:"utf8"}).map(f => f.split("\\").join("/")).filter(f => /\.(ts|css)$/.test(f)).map(f => [f,readFileSync(join(web,f),"utf8")]));
const areaOf = (file: string) => file.split("/")[0];

/** Names that belong to web/ui, also under the names the panels gave them. */
const partNames = new Set(("button iconButton icon input select toggle switchButton badge dot field notice toast dialog modal confirm form menu tabs "
    + "row effects empty loading spinner section details table h el element").split(" "));
const color = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|lab)a?\(/i;

/** Texts that go to `register` of web/app/errors.ts are where they belong. */
function registers(node: ts.Node): boolean {
    for (let at: ts.Node | undefined = node; at; at = at.parent)
        if (ts.isCallExpression(at) && ts.isIdentifier(at.expression) && at.expression.text === "register") return true;
    return false;
}
/** What the browser draws by itself, in another way on each system. Only web/ui makes these, and draws them itself. */
const plain = new Set("button input textarea select option optgroup datalist dialog details summary meter progress".split(" "));
/** Written out, although a token has that value. */
const sized = /font-size:(?:12|13|15|20)px[;}]|border-radius:(?:6|8|10|12|14)px[;}]/;
/** What a panel must not bring itself. */
function own(file: string, text: string): string[] {
    const found: string[] = [];
    if (file.endsWith(".css")) {
        const css = text.replace(/\/\*[\s\S]*?\*\//g,"").replace(/url\([^)]*\)/g,"");
        return [color.test(css) && "color",sized.test(css) && "size of a token",/accent-color|appearance:|::-webkit-|(?:^|[\s,>(}])(?:select|meter|progress|option)(?=[\s.:,{>)[])/.test(css) && "style for a plain control"].filter(f => f !== false);
    }
    const isFunction = (node?: ts.Node) => !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "createElement") {
            const [tag] = node.arguments;
            if (!(ts.isStringLiteralLike(tag) && tag.text === "iframe")) found.push("createElement");
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
            const {text: called} = node.expression, [tag,props] = node.arguments;
            if (called === "h" && tag && ts.isStringLiteralLike(tag)) {
                if (plain.has(tag.text)) found.push("plain " + tag.text);
                if (props && ts.isObjectLiteralExpression(props) && props.properties.some(p => p.name?.getText() === "title")) found.push("title of the browser");
            }
            if (called === "alert" || called === "prompt") found.push("plain " + called);
        }
        if (ts.isPropertyAccessExpression(node) && node.expression.getText() === "window" && /^(alert|confirm|prompt)$/.test(node.name.text)) found.push("plain " + node.name.text);
        // Properties for an element that are written down before it is made, or put on it afterwards.
        if (ts.isObjectLiteralExpression(node)) {
            const names = node.properties.map(p => p.name?.getText()), {parent} = node;
            // `{class:…,...(text ? {title:text} : {})}` is one too, however deep the condition is.
            let around: ts.Node = parent;
            while (ts.isParenthesizedExpression(around) || ts.isConditionalExpression(around)) around = around.parent;
            const spread = ts.isSpreadAssignment(around) && around.parent.properties.some(p => p.name?.getText() === "class");
            if (names.includes("title") && (names.includes("onclick") || spread || ts.isCallExpression(parent) && parent.expression.getText() === "Object.assign" && names.length === 1)) found.push("title of the browser");
        }
        // The names of a page, of a frame and of what the user wrote are no boxes beside the pointer.
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && node.left.name.text === "title"
            && !/^(document|page|frame|next)$/.test(node.left.expression.getText())) found.push("title of the browser");
        if (ts.isFunctionDeclaration(node) && node.name && partNames.has(node.name.text)) found.push("part " + node.name.text);
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && partNames.has(node.name.text)
            && isFunction(node.initializer)) found.push("part " + node.name.text);
        // At least three entries, and at least half of them, are codes of failures with sentences.
        if (ts.isObjectLiteralExpression(node) && !registers(node)) {
            const entries = node.properties.filter(ts.isPropertyAssignment).map(p => [ts.isStringLiteralLike(p.name) || ts.isIdentifier(p.name)
                ? p.name.text : "",p.initializer] as const);
            const codes = entries.filter(([name,value]) => kindOf(name) && ts.isStringLiteralLike(value));
            if (codes.length >= 3 && codes.length * 2 >= entries.length) found.push("texts for codes");
        }
        if (ts.isPropertyAccessExpression(node) && node.name.text === "message"
            && /^(error|\(error as .*\))$/.test(node.expression.getText())) found.push("error.message");
        if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) && color.test(node.text)) found.push("color");
        ts.forEachChild(node,visit);
    };
    visit(ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true));
    return found;
}

function imports(file: string, text: string, files: Files): string[] {
    return ts.preProcessFile(text).importedFiles.map(i => i.fileName).filter(f => f.startsWith(".")).map(f => {
        const path = join(dirname(file),f).split("\\").join("/").replace(/\.js$/,"");
        return [path + ".ts",path + "/index.ts",path].find(p => files.has(p)) ?? path;
    });
}
/** 1 atoms, 2 molecules, 3 organisms, 4 organisms of a domain, 5 screens. The design values below them are style sheets. */
const layerOf = (file: string) => file.startsWith("ui/atoms/") || file === "ui/element.ts" ? 1 : file.startsWith("ui/molecules/") ? 2
    : file.startsWith("ui/organisms/") || file === "ui/index.ts" ? 3 : file.startsWith("ui/") ? 2 : file.split("/")[1] === "parts" ? 4 : 5;
/** Imports that go up, or from the parts of a domain to something that is no part. */
function upwards(files: Files): string[] {
    const found: string[] = [];
    for (const [file,text] of files) {
        const layer = layerOf(file);
        if (layer === 5 || !file.endsWith(".ts")) continue;
        for (const target of imports(file,text,files)) {
            const shared = target.startsWith("../src/") && /\/domain\//.test(target) && layer === 4;
            if (!shared && (target.startsWith("..") || layerOf(target) > layer)) found.push(file + " -> " + target);
        }
        if (layer === 4 && /\bfetch\(|\.request[(<]/.test(text)) found.push(file + " makes a request");
    }
    return found;
}
/** Domains whose parts use each other in a circle. */
function circles(files: Files): string[] {
    const uses = new Map<string,Set<string>>();
    for (const [file,text] of files) if (layerOf(file) === 4 && file.endsWith(".ts"))
        for (const target of imports(file,text,files)) if (layerOf(target) === 4 && areaOf(target) !== areaOf(file)) uses.set(areaOf(file),
            (uses.get(areaOf(file)) ?? new Set()).add(areaOf(target)));
    const reach = (from: string, seen = new Set<string>()): Set<string> => {
        for (const next of uses.get(from) ?? []) if (!seen.has(next)) reach(next,seen.add(next));
        return seen;
    };
    return [...uses.keys()].filter(area => reach(area).has(area)).sort();
}

it("panels bring no parts, colors or texts for failures of their own", () => {
    const areas = new Map<string,string[]>();
    const tokens = ["ui/tokens/tokens.css","ui/tokens/work-tokens.css"];
    // The editor library, the parts themselves and the page that shows them for development.
    for (const [file,text] of all) if (!["ui","gallery","editor.ts"].includes(areaOf(file)) && !tokens.includes(file)) {
        // The one place that interprets failures, and its texts.
        const allowed = ["app/errors.ts","app/messages.ts"].includes(file) ? ["texts for codes","error.message"]
            : [];
        const list = own(file,text).filter(f => !allowed.includes(f));
        areas.set(areaOf(file),[...areas.get(areaOf(file)) ?? [],...new Set(list.map(f => file + ": " + f))]);
    }
    expect([...areas.values()].flat()).toEqual([]);
});

it("nothing in the page is a list or a bar of the browser, not even inside of web/ui", () => {
    const never = /\bh\(\s*"(?:select|option|optgroup|datalist|meter|progress)"/;
    expect([...all].filter(([file,text]) => file.endsWith(".ts") && never.test(text)).map(([file]) => file)).toEqual([]);
    expect([...all].filter(([file,text]) => file.startsWith("ui/") && file.endsWith(".ts") && /type:\s*"(?:time|date|datetime-local|month|week|color|range)"/.test(text)).map(([file]) => file)).toEqual([]);
});

it("imports go only downwards, and parts of domains have no circle", () => {
    expect(upwards(all)).toEqual([]);
    expect(circles(all)).toEqual([]);
});

/** Everything that is loaded together with `file`: what it imports at once, not what it asks for later. */
function loadedWith(starts: string[], files: Files) {
    const found = new Set(starts);
    for (const file of found) {
        const visit = (node: ts.Statement) => {
            const from = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : undefined;
            const onlyTypes = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : ts.isExportDeclaration(node) && node.isTypeOnly;
            if (from && ts.isStringLiteral(from) && !onlyTypes) for (const target of imports(file,`import ${JSON.stringify(from.text)}`,files)) if (files.has(target)) found.add(target);
        };
        if (file.endsWith(".ts")) ts.createSourceFile(file,files.get(file)!,ts.ScriptTarget.Latest).statements.forEach(visit);
    }
    return found;
}
it("the first view takes the parts it shows, not the lists of all parts", () => {
    // The page with its questions, and the panel it opens with.
    const first = loadedWith(["app/main.ts","inbox/panel.ts"],all);
    expect(first).toContain("ui/atoms/button.ts");
    // Comes with the first move of the user, before a click can ask for it.
    expect(all.get("app/acting.ts")).toContain("ui/organisms/dialog");
    expect(all.get("app/main.ts")).toMatch(/prepare\(\)[^]*setTimeout\(ready[^]*"pointermove","pointerdown","keydown"/);
    // A list of parts brings every part along. The others wait until something needs them.
    const later = ["ui/index.ts","ui/atoms/index.ts","ui/molecules/index.ts","ui/molecules/layout.ts","ui/organisms/dialog.ts","ui/organisms/form.ts","ui/motion.ts","ui/molecules/tabs.ts",
        "app/attention.ts","app/messages.ts","sessions/parts/work.ts","ui/molecules/layout.css","ui/atoms/toggle.css",
        "ui/atoms/checkbox.css","sessions/parts/work.css"];
    expect(later.filter(file => !all.has(file))).toEqual([]);
    expect(later.filter(file => first.has(file))).toEqual([]);
});

/** Texts with a word of the code for something that has a Korean name on the page. "Agent Plugins" is the name of a format. */
function foreign(text: string): string[] {
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
        const literal = ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? node.text : "";
        if (/(?<![\w./-]|Agent )Plugins?(?![\w./-])/.test(literal) && (/[가-힣]/.test(literal) || /^Plugins?$/.test(literal.trim().replace(/[()]/g,"")))) found.push(literal);
        ts.forEachChild(node,visit);
    };
    visit(ts.createSourceFile("x.ts",text,ts.ScriptTarget.Latest));
    return found;
}
it("calls a plugin 플러그인 everywhere", () => {
    expect(foreign("say('꺼진 Plugin'); label(name + ' (Plugin)'); say(`Plugin ${id}이(가)`)")).toEqual(["꺼진 Plugin"," (Plugin)","Plugin "]);
    expect(foreign("import './Plugin.js'; class Plugin {} say('ccc-Plugin.json 파일')")).toEqual([]);
    const server = join(web,"../src");
    const sources = readdirSync(server,{recursive:true,encoding:"utf8"}).map(f => f.split("\\").join("/")).filter(f => f.endsWith(".ts") && !f.startsWith("__tests__/"));
    // The Git panel still has one.
    const pages = [...all].filter(([file]) => file.endsWith(".ts") && areaOf(file) !== "git");
    const texts = [...pages,...sources.map(f => ["src/" + f,readFileSync(join(server,f),"utf8")] as const)];
    // Reading the code of every file takes long, and most do not have the word at all.
    const named = texts.filter(([,text]) => /\bPlugins?\b/.test(text));
    expect(named.length).toBeGreaterThan(0);
    expect(named.flatMap(([file,text]) => foreign(text).map(t => file + ": " + t))).toEqual([]);
});

it("the shipped page has no trace of the gallery", () => {
    for (const [file,text] of all) if (areaOf(file) !== "gallery" && file.endsWith(".ts")) expect(imports(file,text,
        all).filter(f => areaOf(f) === "gallery"),file).toEqual([]);
    const assets = join(web,"../dist/web/assets");
    if (existsSync(assets)) for (const name of readdirSync(assets).filter(f => /\.(js|css)$/.test(f))) expect(readFileSync(join(assets,name),"utf8"),
        relative(web,name)).not.toContain("gallery-part");
});

it("notices each thing that a panel must not bring", () => {
    const code = (text: string) => own("x/panel.ts",text);
    expect(code("document.createElement('div')")).toEqual(["createElement"]);
    expect(code("document.createElement('iframe'); document.createElementNS(space,'svg')")).toEqual([]);
    expect(code("h('button',{}); h('div',{title:'x'}); h('div',{},'title'); row({title:'x'}); node.title = 'x'; document.title = 'x'; window.confirm('x'); alert('x')"))
        .toEqual(["plain button","title of the browser","title of the browser","plain confirm","plain alert"]);
    expect(code("const p = {title:'x',onclick() {}}; Object.assign(node,{title}); Object.assign(entry,{title,at})")).toEqual(["title of the browser","title of the browser"]);
    expect(code("const p = {class:'x',...(tip ? {title:tip} : {})}; const q = {id,...(name ? {title:name} : {})}")).toEqual(["title of the browser"]);
    expect(own("x/a.css",".x select{top:0}.y{border-radius:8px}")).toEqual(["size of a token","style for a plain control"]);
    expect(own("x/a.css",".selected{top:0}.x{user-select:none}.ui-select{border-radius:9px}")).toEqual([]);
    expect(code("function button() {} const dialog = () => 1; const row = 5; const rows = () => 1")).toEqual(["part button","part dialog"]);
    expect(code("const css = `.x{color:#fff}` + `${a} rgb(1,2,3) ${b}`")).toEqual(["color","color"]);
    expect(code("const link = '#p/1', label = '이슈 #12'")).toEqual([]);
    expect(code("const t = {busy:'x',changed:'y',conflict:'z',other:'w'}")).toEqual(["texts for codes"]);
    expect(code("register('x',{...wrap({busy:'x',changed:'y',conflict:'z'}),limit:'l'})")).toEqual([]);
    expect(code("register('x',{busy:'x',changed:'y',conflict:'z'})")).toEqual([]);
    expect(code("const t = {question:'a',approval:'b',conflict:'c',limit:'d',completed:'e',failed:'f',unknown:'g'}")).toEqual([]);
    expect(code("say((error as Error).message); say(error.message); say(commit.message)")).toEqual(["error.message","error.message"]);
    expect(own("x/a.css","/* #fff */ .x{color:var(--text)}")).toEqual([]);
    expect(own("x/a.css",".x{color:#fff}")).toEqual(["color"]);
});

/** Late parts that the page asks for without `load`. After an update such a file is gone, and only `load` knows what to say then. */
function unsaid(text: string): string[] {
    const found: string[] = [];
    const visit = (node: ts.Node, said: boolean): void => {
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && !said) found.push(node.arguments[0].getText());
        // The entry of a panel, which `createHost` loads.
        const loads = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "load"
            || ts.isPropertyAssignment(node) && node.name.getText() === "load" && ts.isArrowFunction(node.initializer) && !ts.isBlock(node.initializer.body);
        node.forEachChild(child => visit(child,said || loads));
    };
    visit(ts.createSourceFile("x.ts",text,ts.ScriptTarget.Latest,true),false);
    return found;
}
it("asks for every late part in the way that says why it cannot come", () => {
    expect(unsaid("load(() => import('./a')); const p = {load:() => on() ? import('./b') : import('./c')}; void import('./d'); const q = {load:async () => { await import('./e'); }}")).toEqual(["'./d'","'./e'"]);
    // The connection does without the texts for refusals if they cannot come.
    expect([...all].filter(([file]) => file.endsWith(".ts")).flatMap(([file,text]) => unsaid(text).map(part => file + " " + part))).toEqual(['app/connection.ts "./messages"']);
});

it("notices imports that go up and circles", () => {
    const files = new Map(Object.entries({"ui/atoms/a.ts":"import '../molecules/m'",
        "ui/molecules/m.ts":"import '../atoms/a'; import '../../git/parts/g'",
        "git/parts/g.ts":"import '../../ui/index'; import '../../inbox/parts/i'; import '../panel'",
        "inbox/parts/i.ts":"import '../../git/parts/g'; app.request('x')","git/panel.ts":"import './parts/g'","ui/index.ts":""}));
    expect(upwards(files)).toEqual(["ui/atoms/a.ts -> ui/molecules/m.ts","ui/molecules/m.ts -> git/parts/g.ts","git/parts/g.ts -> git/panel.ts",
        "inbox/parts/i.ts makes a request"]);
    expect(circles(files)).toEqual(["git","inbox"]);
});

it("names the pages as the user knows them", () => {
    expect(panels.filter(p => p.entry === "page" && !p.within && !p.hidden).map(p => p.title)).toEqual(["홈"]);
    expect(panels.filter(p => p.within).map(p => [p.title,p.within]).sort()).toEqual([["대시보드","home"],["알림","home"],["자동화","home"],["작업","home"]]);
    // It belongs to a session. The page about all of them is reached from the dashboard.
    expect(panels.filter(p => p.overview).map(p => [p.title,p.entry])).toEqual([["세션 관계","session"]]);
});
