import { describe, expect, it } from "vitest";
import { tree, type Line } from "../../web/git/files";

const rows = ["README.md","src/app/deep/a.ts","src/app/deep/b.ts","src/main.ts","web/ui/x.css"].map(path => ({path}));
const text = (line: Line<{path: string}>) => " ".repeat(line.depth) + ("row" in line ? line.row.path : `${line.open ? "-" : "+"}${line.folder} ${line.rows.length}`);

describe("the changed files below their folders", () => {
    it("shares a line between folders that hold nothing else", () => {
        expect(tree(rows,() => false).map(text)).toEqual(["-src 3"," -app/deep 2","  src/app/deep/a.ts","  src/app/deep/b.ts"," src/main.ts","-web/ui 1"," web/ui/x.css","README.md"]);
    });
    it("hides what is below a closed folder and still knows its files", () => {
        const lines = tree(rows,path => path === "src/");
        expect(lines.map(text)).toEqual(["+src 3","-web/ui 1"," web/ui/x.css","README.md"]);
        expect("rows" in lines[0] && lines[0].rows).toEqual(rows.slice(1,4));
    });
    it("shows every file exactly once", () => {
        expect(tree(rows,() => false).flatMap(line => "row" in line ? [line.row.path] : []).sort()).toEqual(rows.map(r => r.path).sort());
        expect(tree([],() => false)).toEqual([]);
    });
});
