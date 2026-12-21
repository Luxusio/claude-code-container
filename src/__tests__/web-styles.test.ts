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
    const found: string[] = [], text = css.replace(/\/\*[\s\S]*?\*\//g,"");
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
/** Style sheets inside code are template strings with rules in them. */
function sheets(file: string): string[] {
    const text = readFileSync(file,"utf8"), found: string[] = [];
    if (file.endsWith(".css")) return [text];
    const visit = (node: ts.Node): void => {
        if (ts.isNoSubstitutionTemplateLiteral(node) && /^\s*[.#:*\w][^{};]*\{[^{}]*:[^{}]*\}/.test(node.text)) found.push(node.text);
        ts.forEachChild(node,visit);
    };
    visit(ts.createSourceFile(file,text,ts.ScriptTarget.Latest));
    return found;
}
/** Class names that the rules of an area style in the whole page: the one each selector starts with.
 *  `.term .bar` and `.term.bar` reach only what is in or on `.term`, so `term` is the root and `bar` is nobody else's concern. */
function reached(css: string) {
    return new Set(selectors(css).flatMap(selector => {
        const first = /^(?:[^\s>+~([]|\([^)]*\)|\[[^\]]*\])*/.exec(selector)![0].replace(/\[[^\]]*\]/g,""), names = (text: string) => [...text.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map(([,name]) => name);
        const [own] = names(first.replace(/\([^)]*\)/g,""));
        return own ? [own] : names(first);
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
        readdirSync(join(web,d.name),{recursive:true,encoding:"utf8"}).filter(f => /\.(css|ts)$/.test(f)).flatMap(f => sheets(join(web,d.name,f))).join("\n")]));
    // The check is worth nothing if it does not find the style sheets.
    for (const [area,name] of [["app","dialog"],["dashboard","dash-bar"],["git","g-bar"],["terminal","term"],["extensions","ext"]]) expect(reached(areas.get(area)!),area).toContain(name);
    expect(collisions(areas).filter(c => !accepted.includes(c))).toEqual([]);
});

it("finds a class that two areas define, and accepts one inside an own root", () => {
    const found = (a: string, b: string) => collisions(new Map([["one",a],["two",b],["app",a + b]]));
    expect(found(".bar{top:0}","@container x (max-width:9px){.foo,.bar:hover{top:1px}}")).toEqual([".bar: one, two"]);
    expect(found(".one.bar{top:0}",".two.bar{top:0}")).toEqual([]);
    expect(found(".bar>b{top:0}","div:is(.bar,.baz) i{top:0}")).toEqual([".bar: one, two"]);
    expect(found(".one .bar{top:0}.one :is(.bar,b){top:0}",".two .bar{top:0}/* .one{top:0} */")).toEqual([]);
    expect(found(".bar{background:url(a.png)}",".x[title=\".bar\"]{top:0}")).toEqual([]);
});
