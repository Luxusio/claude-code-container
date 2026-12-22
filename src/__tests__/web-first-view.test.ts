import { build, type Plugin } from "esbuild-wasm";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, expect, it } from "vitest";
// @ts-expect-error A script of the build without types.
import { firstView } from "../../scripts/lib/first-view.mjs";

let folder = "";
afterEach(() => rmSync(folder,{recursive:true,force:true}));

it("what the page loads as soon as it opens shares one file, whatever other panels use of it", async () => {
    folder = realpathSync(mkdtempSync(join(tmpdir(),"ccc-first-")));
    const web = join(folder,"web"), file = (name: string) => join(web,name + ".ts");
    mkdirSync(web);
    const part = (name: string) => writeFileSync(file(name),`export const ${name} = () => console.log("part ${name}");`);
    const uses = (name: string, parts: string[], more = "") =>
        writeFileSync(file(name),parts.map(p => `import { ${p} } from "./${p}";`).join("\n") + parts.map(p => p + "();").join("") + more);
    ["shell","list","entry","choice"].forEach(part);
    uses("main",["shell"],'void import("./opened"); void import("./other"); void import("./third");');
    uses("opened",["shell","list","entry","choice"]);
    // Without help every one of these sets makes a file of its own.
    uses("other",["shell","list"]);
    uses("third",["list","entry"]);
    const first: Plugin = await firstView(file("main"),[file("opened")],[]);
    const {metafile} = await build({entryPoints:[file("main")],bundle:true,splitting:true,format:"esm",write:false,metafile:true,
        outdir:join(folder,"out"),plugins:[first]});
    const outputs = Object.values(metafile.outputs);
    const holding = (name: string) => outputs.filter(o => Object.entries(o.inputs).some(([path,{bytesInOutput}]) => basename(path) === name + ".ts" && bytesInOutput));
    expect(["list","entry","choice"].map(name => holding(name).length)).toEqual([1,1,1]);
    expect(new Set(["list","entry","choice"].flatMap(holding)).size).toBe(1);
    // They come with the page itself, so opening the first panel asks for one file only.
    const main = outputs.find(o => o.entryPoint && basename(o.entryPoint) === "main.ts")!;
    const atOnce = main.imports.filter(i => i.kind === "import-statement").map(i => metafile.outputs[i.path]);
    expect(atOnce).toEqual(holding("list"));
    expect(holding("shell")).toEqual(holding("list"));
},30000);
