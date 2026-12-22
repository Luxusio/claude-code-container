import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readText, writeText } from "../files/adapters/checkout-files.js";

/** Another program acts after CCC has written its version beside the file and before it takes the place of the file. */
const between = vi.hoisted(() => ({written:undefined as (() => void) | undefined}));
vi.mock("node:fs",async original => {
    const fs = await original<typeof import("node:fs")>();
    return {...fs,fsyncSync(fd: number) {
        fs.fsyncSync(fd);
        const act = between.written;
        between.written = undefined;
        act?.();
    }};
});
let folder: string, file: string;
beforeEach(() => {
    folder = realpathSync.native(mkdtempSync(join(tmpdir(),"ccc-race-")));
    file = join(folder,"a.txt");
    writeFileSync(file,"one");
});
afterEach(() => {
    between.written = undefined;
    rmSync(folder,{recursive:true,force:true});
});

const others = [["changed",() => writeFileSync(file,"theirs"),"theirs"],["deleted",() => rmSync(file),undefined]] as const;
it.each(others)("does not take the place of a file that was %s meanwhile",(_what,act,left) => {
    const {revision} = readText(folder,"a.txt");
    between.written = act;
    expect(() => writeText(folder,"a.txt","mine",revision)).toThrow();
    expect(between.written).toBeUndefined();
    expect(readdirSync(folder)).toEqual(left === undefined ? [] : ["a.txt"]);
    if (left !== undefined) expect(readFileSync(file,"utf8")).toBe(left);
});
