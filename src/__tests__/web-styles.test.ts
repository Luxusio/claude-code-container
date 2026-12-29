import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const web = join(import.meta.dirname,"../../web");
/** Its classes are there for every panel. */
const shared = "app";
/** Known and harmless. web/sessions hides parts of the terminal the same way as web/terminal does. */
const accepted = [".term: sessions, terminal"];

/** Selectors of every rule, also inside @media and @container. */
function selectors(css: string): string[] {
    const found: string[] = [], text = bare(css);
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === "{") { const head = text.slice(start,i).trim(); if (head && !head.startsWith("@")) found.push(...split(head)); }
        if ("{};".includes(text[i])) start = i + 1;
    }
    return found;
}
/** At commas outside of brackets. */
function split(head: string) {
    const parts = [""];
    let depth = 0;
    for (const c of head) { depth += "([".includes(c) ? 1 : ")]".includes(c) ? -1 : 0; if (c === "," && !depth) parts.push(""); else parts[parts.length - 1] += c; }
    return parts.map(p => p.trim());
}
const bare = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g,"");
/** Style sheets inside code are strings with rules in them. A value put into one counts as the word `x`. */
function sheets(name: string, text: string): string[] {
    const found: string[] = [];
    if (name.endsWith(".css")) return [text];
    const visit = (node: ts.Node): void => {
        const css = bare(ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map(s => "x" + s.literal.text).join("") : "");
        if (/^\s*(?:@|[.#:*[\w][^{};]*\{)/.test(css) && /\{[^{}]*:[^{}]*\}/.test(css)) found.push(css);
        ts.forEachChild(node,visit);
    };
    visit(ts.createSourceFile(name,text,ts.ScriptTarget.Latest));
    return found;
}
/** Class names that the rules of an area style in the whole page: the first one in each selector.
 *  `.term .bar` and `.term.bar` reach only what is in or on `.term`, so `term` is the root and `bar` is nobody else's concern.
 *  An element is no root: `div .bar` reaches every `bar`. An ID is one. */
function reached(css: string) {
    const names = (text: string) => [...text.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map(([,name]) => name);
    return new Set(selectors(css).flatMap(selector => {
        for (const part of selector.replace(/\[[^\]]*\]/g,"").replace(/:not\((?:[^()]|\([^()]*\))*\)/g,"").match(/(?:[^\s>+~(]|\((?:[^()]|\([^()]*\))*\))+/g) ?? []) {
            const outside = part.replace(/\((?:[^()]|\([^()]*\))*\)/g,""), [own] = names(outside);
            if (own) return [own];
            if (outside.includes("#")) return [];
            const inside = names(part);
            if (inside.length) return inside;
        }
        return [];
    }));
}
/** Classes that two areas define without an own root around them. */
function collisions(areas: Map<string,string>) {
    const owners = new Map<string,string[]>();
    for (const [area,css] of areas) if (area !== shared) for (const name of reached(css)) owners.set(name,[...owners.get(name) ?? [],area]);
    return [...owners].filter(([,list]) => list.length > 1).map(([name,list]) => "." + name + ": " + list.sort().join(", ")).sort();
}

it("no two areas of the page style the same class", () => {
    const areas = new Map(readdirSync(web,{withFileTypes:true}).filter(d => d.isDirectory()).map(d => [d.name,
        readdirSync(join(web,d.name),{recursive:true,encoding:"utf8"}).filter(f => /\.(css|ts)$/.test(f) && !(d.name === "ui" && f === "contrast.css")).flatMap(f => sheets(f,readFileSync(join(web,d.name,f),"utf8"))).join("\n")]));
    // The check is worth nothing if it does not find the style sheets.
    for (const [area,name] of [["app","brand"],["dashboard","dash-bar"],["git","git-panel2"],["terminal","term"],["plugins","plugin-card"]]) expect(reached(areas.get(area)!),area).toContain(name);
    expect(collisions(areas).filter(c => !accepted.includes(c))).toEqual([]);
    // Ensure ui/contrast.css stays strictly scoped inside @media(forced-colors:active) so it cannot leak normal-mode overrides.
    const contrast = readFileSync(join(web,"ui","contrast.css"),"utf8").replace(/\/\*[\s\S]*?\*\//g,"").trim();
    expect(contrast.replace(/@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{[\s\S]*\}$/,"").trim()).toBe("");
});

/** A name is either a part, and has rules of its own, or a state that is added to parts (`.dot.waiting`, `body.waiting`).
 *  As both, its own rules also change everything that is in that state. The class of the part comes first. */
function ambiguous(css: string) {
    const parts = new Set<string>(), states = new Set<string>();
    for (const selector of selectors(css)) {
        const elements = selector.replace(/\[[^\]]*\]/g,"").replace(/\((?:[^()]|\([^()]*\))*\)/g,"").split(/[\s>+~]+/).filter(Boolean);
        for (const element of elements) {
            const names = [...element.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map(([,name]) => name);
            for (const name of /^(body|html|:root)\b/.test(element) ? names : names.slice(1)) states.add(name);
        }
        const root = elements.find(e => e.includes(".") || e.includes("#")) ?? "";
        const [,alone] = /^\.([\w-]+)(?::[\w-]+)*$/.exec(root) ?? [];
        if (alone) parts.add(alone);
    }
    return [...parts].filter(name => states.has(name)).sort();
}
/** Older names. Take one off when its area uses web/ui. Never add one. */
const twice = ["bad","checkout","danger","good","icon","quiet"];

it("no name is a part and also a state of other parts", () => {
    const files = readdirSync(web,{recursive:true,encoding:"utf8"}).map(f => f.split("\\").join("/"))
        .filter(f => /\.(css|ts)$/.test(f) && !f.startsWith("gallery/"));
    const css = files.flatMap(f => sheets(f,readFileSync(join(web,f),"utf8"))).join("\n");
    expect(ambiguous(css).filter(name => !twice.includes(name))).toEqual([]);
});

it("finds a name that is a part and a state", () => {
    expect(ambiguous(".dot.waiting{top:0}.waiting{min-height:170px}")).toEqual(["waiting"]);
    expect(ambiguous("body.waiting main{top:0}@media(width<9px){.waiting:focus{top:0}}")).toEqual(["waiting"]);
    expect(ambiguous(".menu>.row.open{top:0}.open b,.x{top:0}")).toEqual(["open"]);
    // Inside an own root, or on an element that says what it is.
    expect(ambiguous(".dot.waiting{top:0}.dialog .waiting{top:0}#a>.waiting{top:0}")).toEqual([]);
    expect(ambiguous(".row{top:0}button.row:hover{top:0}.row.open{top:0}.list:not(.row) i{top:0}")).toEqual([]);
});

it("finds a class that two areas define, and accepts one inside an own root", () => {
    const found = (a: string, b: string) => collisions(new Map([["one",a],["two",b],["app",a + b]]));
    expect(found(".bar{top:0}","@container x (max-width:9px){.foo,.bar:hover{top:1px}}")).toEqual([".bar: one, two"]);
    expect(found(".one.bar{top:0}",".two.bar{top:0}")).toEqual([]);
    expect(found(".bar>b{top:0}","div:is(.bar,.baz) i{top:0}")).toEqual([".bar: one, two"]);
    expect(found(".one .bar{top:0}.one :is(.bar,b){top:0}",".two .bar{top:0}/* .one{top:0} */")).toEqual([]);
    expect(found(".bar{background:url(a.png)}",".x[title=\".bar\"]{top:0}")).toEqual([]);
    // An element around a class does not make it the area's own.
    for (const around of ["div ","body>","*+",":root ","[hidden] ",":not(.one) ","div:is(section,b) "]) expect(found(".bar{top:0}",around + ".bar{top:0}"),around).toEqual([".bar: one, two"]);
    expect(found(".bar{top:0}","#two .bar{top:0}div#two>.bar{top:0}body .two .bar{top:0}")).toEqual([]);
});

it("finds the style sheets inside code", () => {
    const names = (code: string) => [...reached(sheets("a.ts",code).join("\n"))];
    for (const css of ["`.bar{top:0}`","`/* why */ .bar{top:0}`","`.bar{color:${c}}`","`${rules}.bar{top:0}`","`@media (width<9px){.bar{top:0}}`","`@import 'x'; .bar{top:0}`","'.bar{top:0}'"]) expect(names("const css = " + css),css).toEqual(["bar"]);
    expect(names("say(`<b class=\"x\">{a.bar:1}</b>`); say(`${n}.bar files`); import './x.bar'")).toEqual([]);
});

/** Rules of a style sheet as pairs of one selector and its declarations. */
const rules = (css: string) => [...bare(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([,head,body]) => split(head.trim()).map(selector => [selector,body] as const));
/** What makes the page look like several products. */
function odd(css: string): string[] {
    const found: string[] = [];
    for (const [selector,body] of rules(css)) {
        // A blocked button is flat and grey. A dashed edge is louder than its neighbours and looks like a place to drop something.
        if (/:disabled|aria-disabled/.test(selector) && /dashed/.test(body)) found.push("dashed: " + selector);
        // Korean words stay whole. `body` says so for all.
        if (/word-break:(?!keep-all)/.test(body)) found.push("word-break: " + selector);
    }
    return found;
}

it("blocked buttons and Korean words look the same everywhere", () => {
    const files = readdirSync(web,{recursive:true,encoding:"utf8"}).filter(f => /\.(css|ts)$/.test(f));
    expect(files.flatMap(f => sheets(f,readFileSync(join(web,f),"utf8"))).flatMap(odd)).toEqual([]);
    expect(rules(readFileSync(join(web,"app/app.css"),"utf8")).find(([selector]) => selector === "body")?.[1]).toContain("word-break:keep-all");
    expect(odd("@media(width<9px){.a,.b:disabled{border:1px dashed}}.c[aria-disabled=true]{border:1px solid}.d{word-break:break-all}"))
        .toEqual(["dashed: .b:disabled","word-break: .d"]);
});

/** The outermost class of each section of the settings that uses the shared frame. */
const sections: Record<string,string> = {accounts:"acct",environments:"environments",plugins:"plugins",system:"sys-panel",dashboard:"dash-file",integrations:"ccc-integrations",app:"general"};

it("the settings give every section its frame, width and heading", () => {
    const settings = readFileSync(join(web,"app/settings.ts"),"utf8");
    // No section is left out.
    expect(settings).toContain('h("div",{class:"section-panel"},h("h2",{},entry.title),place)');
    for (const [area,root] of Object.entries(sections)) {
        const files = readdirSync(join(web,area),{recursive:true,encoding:"utf8"}).filter(f => /\.(css|ts)$/.test(f)).map(f => readFileSync(join(web,area,f),"utf8"));
        expect(files.some(text => text.includes(`class:"${root}"`)),`${area} has .${root}`).toBe(true);
        const own = files.flatMap(rules).filter(([selector]) => selector === "." + root || selector === "." + root + ">*").map(([,body]) => body);
        expect(own.filter(body => /(?:^|;)(?:padding|max-width|height|overflow):/.test(body)),area).toEqual([]);
    }
});
