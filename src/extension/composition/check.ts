import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkRequest } from "../adapters/core-operations.js";
import { readFolder } from "../adapters/copies.js";
import { extensionHost } from "../adapters/host.js";
import { defaultLimits, type Launcher } from "../adapters/process.js";
import { admit, ExtensionError, pagesOf } from "../domain/index.js";
import { pageLimit, parse } from "./extensions.js";

/** For authors: the same reading, manifest check, process and registration as in CCC, in a temporary folder.
 *  Resolves to whether the extension can be used. */
export async function checkExtension(folder: string, print: (line: string) => void, launcher?: Launcher): Promise<boolean> {
    const temporary = mkdtempSync(join(tmpdir(),"ccc-check-")), directory = join(temporary,"copy"), data = join(temporary,"data");
    const problems: string[] = [];
    let output = () => "";
    try {
        const {files,omitted} = await readFolder(resolve(folder)), manifest = parse(files);
        print(manifest.id + " " + manifest.version);
        print("사본에 들어가는 파일 " + files.length + "개: " + files.map(f => f.path).join(", "));
        if (omitted.length) print("개인 파일이라 제외: " + omitted.join(", "));
        mkdirSync(data);
        for (const {path,bytes} of files) {
            const file = join(directory,...path.split("/"));
            mkdirSync(dirname(file),{recursive:true});
            writeFileSync(file,bytes,{mode:0o400});
        }
        const problem = (_code: string, message: string) => { problems.push(message); };
        const host = extensionHost({id:manifest.id,version:manifest.version,directory,data,main:manifest.main,launcher,
            settings:{values:{},secrets:{}},limits:defaultLimits,
            secrets:() => [],prepare:async () => undefined,
            admit:items => admit(manifest,files.map(f => f.path),items),
            async call(operation,input) {
                checkRequest(manifest,operation,input);
                throw new ExtensionError("unavailable","검사에서는 CCC에 요청하지 않습니다: " + operation);
            },
            events:{contributions:() => undefined,problem,gaveUp:problem,idle:() => undefined}});
        output = host.output;
        try {
            const items = await host.start();
            for (const {kind,id,data} of items) print("등록: " + kind + " " + id + (typeof data.title === "string" ? " (" + data.title + ")" : ""));
            for (const page of new Set(pagesOf(items)))
                if (files.find(f => f.path === page)!.bytes.length > pageLimit) problems.push("화면 파일은 1MB까지 표시할 수 있습니다: " + page);
        } finally { await host.stop(); }
    } catch (error) { problems.push((error as Error).message); }
    finally { rmSync(temporary,{recursive:true,force:true}); }
    if (output()) print("출력:\n" + output().trimEnd());
    for (const problem of problems) print("문제: " + problem);
    print(problems.length ? "사용할 수 없습니다." : "사용할 수 있습니다.");
    return problems.length === 0;
}
