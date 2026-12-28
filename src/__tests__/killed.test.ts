import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { killedAfter, killedAtEveryStep } from "./helpers/killed.js";
import { killable, walk, type Draw } from "./helpers/walk.js";

const module = new URL("./helpers/killed-example.ts",import.meta.url), places: string[] = [];
function place() {
    const root = mkdtempSync(join(tmpdir(),"ccc killed "));
    places.push(root);
    mkdirSync(join(root,"old"));
    for (const name of ["1","2"]) writeFileSync(join(root,"old",name),name);
    return root;
}
afterEach(() => { for (const root of places.splice(0)) rmSync(root,{recursive:true,force:true}); });
const names = (steps: string[]) => steps.map(step => step.replace(/ [^ (].*/,""));

it("ends an operation after each of its steps, also in the middle of large ones",async () => {
    const seen: string[] = [];
    const steps = await killedAtEveryStep(place,root => ({module,operation:"moves",args:[root]}),(root,{killed,steps,value}) => {
        seen.push(readdirSync(root).map(name => name + ":" + readdirSync(join(root,name)).map(file => file + "=" + readFileSync(join(root,name,file),"utf8"))).sort().join(" "));
        if (!killed) {
            expect(value).toBe("text");
            expect(names(steps)).toEqual(["mkdirSync","writeFileSync (half)","writeFileSync","cpSync (half)","cpSync","rmSync (half)","rmSync","renameSync"]);
        }
    });
    expect(steps).toBe(8);
    expect(seen).toEqual([
        "new: old:1=1,2=2","new:a=te old:1=1,2=2","new:a=text old:1=1,2=2",
        "copy:1=1 new:a=text old:1=1,2=2","copy:1=1,2=2 new:a=text old:1=1,2=2",
        "copy:1=1,2=2 new:a=text old:2=2","copy:1=1,2=2 new:a=text",
        "copy:1=1,2=2 old:a=text","copy:1=1,2=2 old:a=text",
    ]);
});
it("sees promises and programs, and returns answers and errors",async () => {
    const root = place(), {killed,steps} = await killedAfter(0,{module,operation:"waits",args:[root]});
    expect(killed).toBe(false);
    expect(names(steps)).toEqual(["writeFile (half)","writeFile","execFileSync","rename"]);
    expect(steps[2]).toContain(basename(process.execPath));
    const other = place();
    expect(await killedAfter(3,{module,operation:"waits",args:[other]})).toMatchObject({killed:true});
    expect([existsSync(join(other,"part")),existsSync(join(other,"whole"))]).toEqual([true,false]);
    expect((await killedAfter(0,{module,operation:"refuses"})).error).toMatchObject({message:"no",code:"refused"});
});
it("names the step after which a promise is broken",async () => {
    await expect(killedAtEveryStep(place,root => ({module,operation:"moves",args:[root]}),root => {
        if (!existsSync(join(root,"old","1")) && !existsSync(join(root,"copy"))) throw new Error("lost");
        if (!existsSync(join(root,"old"))) throw new Error("not at its place");
    })).rejects.toThrow(/not at its place\nKilled after step 7:\n {2}mkdirSync/);
});
it("kills steps of a walk, the same ones for the same seed",async () => {
    const runs = await Promise.all([1,2].map(async () => {
        const did: string[] = [];
        await walk(() => {
            const root = place();
            return {
                steps:[(draw: Draw) => existsSync(join(root,"part")) ? undefined : killable("wait",{module,operation:"waits",args:[root]},draw,4)],
                check() { did.push(readdirSync(root).join()); },
                refused:() => false,
            };
        },{walks:2,seed:6,length:3});
        return did;
    }));
    expect(runs[0]).toEqual(runs[1]);
    expect(new Set(runs[0]).size).toBeGreaterThan(1);
});
