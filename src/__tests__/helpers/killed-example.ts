import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export function moves(root: string) {
    mkdirSync(join(root,"new"));
    writeFileSync(join(root,"new","a"),"text");
    cpSync(join(root,"old"),join(root,"copy"),{recursive:true});
    rmSync(join(root,"old"),{recursive:true});
    renameSync(join(root,"new"),join(root,"old"));
    return readFileSync(join(root,"old","a"),"utf8");
}
export async function waits(root: string) {
    await writeFile(join(root,"part"),"text");
    execFileSync(process.execPath,["--version"]);
    await rename(join(root,"part"),join(root,"whole"));
}
export function refuses() { throw Object.assign(new Error("no"),{code:"refused"}); }
