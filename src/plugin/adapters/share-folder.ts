import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { PluginError, type SourceFile } from "../domain/index.js";

/** Writes the files into a new folder of the user. One that exists is never touched. */
export async function writeShare(path: string, files: readonly SourceFile[]) {
    if (!isAbsolute(path)) throw new PluginError("folder-invalid","폴더의 전체 경로를 입력하세요.");
    const parent = await stat(dirname(path)).catch(() => undefined);
    if (!parent?.isDirectory()) throw new PluginError("folder-invalid","이 폴더가 없습니다: " + dirname(path));
    try { await mkdir(path); }
    catch (error) {
        const {code} = error as NodeJS.ErrnoException;
        throw new PluginError("folder-invalid",code === "EEXIST" ? "이미 있는 폴더입니다. 새 폴더 이름을 입력하세요." : "폴더를 만들지 못했습니다 (" + code + ").");
    }
    for (const file of files) {
        const target = join(path,...file.path.split("/"));
        await mkdir(dirname(target),{recursive:true});
        await writeFile(target,file.bytes,{flag:"wx"});
    }
}
