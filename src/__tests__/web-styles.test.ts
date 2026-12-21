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
        readdirSync(join(web,d.name),{recursive:true,encoding:"utf8"}).filter(f => /\.(css|ts)$/.test(f)).flatMap(f => sheets(f,readFileSync(join(web,d.name,f),"utf8"))).join("\n")]));
    // The check is worth nothing if it does not find the style sheets.
    for (const [area,name] of [["app","dialog"],["dashboard","dash-bar"],["git","git-panel2"],["terminal","term"],["extensions","ext"]]) expect(reached(areas.get(area)!),area).toContain(name);
    expect(collisions(areas).filter(c => !accepted.includes(c))).toEqual([]);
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
