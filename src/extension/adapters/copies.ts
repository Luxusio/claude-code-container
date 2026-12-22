import { createHash, randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { mkdir, open, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { featureDirectory } from "../../server/adapters/json-store.js";
import { checkFiles, checkPath, ExtensionError, isPrivateFolder, isPrivatePath, limits, listing, manifestFile, withoutPrivate, type SourceFile } from "../domain/index.js";
import type { Copies } from "../ports/index.js";

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
export function revisionOf(files: readonly SourceFile[]) {
    checkFiles(files.map(f => ({path:f.path,size:f.bytes.length})));
    return sha256(listing(files.map(f => ({path:f.path,sha256:sha256(f.bytes)}))));
}

/** Reads every regular file. A link could point anywhere and change later, so it is refused. */
async function readTree(root: string, skip: (path: string, directory: boolean) => boolean): Promise<SourceFile[]> {
    const files: SourceFile[] = [];
    let total = 0;
    async function walk(directory: string) {
        for (const entry of await readdir(directory,{withFileTypes:true})) {
            const full = join(directory,entry.name), path = relative(root,full).split(sep).join("/");
            if (skip(path,entry.isDirectory())) continue;
            if (entry.isDirectory()) { await walk(full); continue; }
            if (!entry.isFile()) throw new ExtensionError("package-unsafe","링크나 특수 파일은 사용할 수 없습니다: " + path);
            const file = await open(full,"r");
            try {
                const {size} = await file.stat();
                total += size;
                if (files.length >= limits.files || total > limits.bytes) checkFiles([{path,size:Infinity}]);
                const bytes = await file.readFile();
                files.push({path:path.normalize("NFC"),bytes});
            } finally { await file.close(); }
        }
    }
    await walk(root);
    return files;
}

/** The system refused to read a file. Any other exception is an error in this code. */
const isSystem = (error: unknown): error is NodeJS.ErrnoException => typeof (error as NodeJS.ErrnoException | undefined)?.syscall === "string";
const isAbsent = (error: unknown) => isSystem(error) && ["ENOENT","ENOTDIR"].includes(error.code!);
/** Only reading a source can fail like this. The same error in the folder of CCC is one of CCC. */
function unreadable(root: string, error: unknown): unknown {
    if (!isSystem(error)) return error;
    const inside = error.path?.startsWith(root + sep) ? ": " + relative(root,error.path).split(sep).join("/") : "";
    return new ExtensionError("folder-unreadable",
        "확장 폴더를 읽지 못했습니다 (" + error.code + ")" + inside + ". 폴더와 권한을 확인한 뒤 다시 시도하세요.");
}
/** What a source offers for a copy, and which private files were left out. */
export interface Content { files: SourceFile[]; omitted: string[] }
/** A folder the user connected. Version control data, command links of packages and private files are not part of it. */
export async function readFolder(path: string): Promise<Content & {path: string}> {
    if (!isAbsolute(path)) throw new ExtensionError("folder-invalid","폴더의 전체 경로를 입력하세요.");
    let root;
    try {
        root = await realpath(path);
        // Checked first, so a wrong choice such as the home folder is never read.
        if (!lstatSync(join(root,manifestFile)).isFile()) throw new Error();
    } catch (error) {
        if (isSystem(error) && !isAbsent(error)) throw unreadable(root ?? path,error);
        throw new ExtensionError("folder-invalid","이 폴더에 " + manifestFile + " 파일이 없습니다. 확장 폴더를 선택하세요.");
    }
    const named: string[] = [];
    const all = await readTree(root,(p,directory) => {
        if (/(^|\/)(\.git|\.DS_Store|node_modules\/\.bin|node_modules\/\.cache)$/.test(p)) return true;
        // Not even read.
        const hidden = directory ? isPrivateFolder(p) : isPrivatePath(p);
        if (hidden) named.push(directory ? p + "/" : p);
        return hidden;
    }).catch((error: unknown) => { throw unreadable(root,error); });
    const {files,omitted} = withoutPrivate(all);
    return {path:root,files,omitted:[...named,...omitted].sort()};
}

const root = () => join(featureDirectory("extensions"),"copies");
const folder = (extension: string, revision = "") => join(root(),extension,revision);

/** Working folder of the processes. Shared by all versions, so that a copy stays as it was installed. */
const dataFolder = (extension: string) => join(featureDirectory("extensions"),"data",extension);

/** Private copies. The name is the hash of the content, checked again before each start. */
export const copies: Copies & {directory: typeof folder; verify(extension: string, revision: string): Promise<SourceFile[]>; data: typeof dataFolder; prepareData(extension: string): Promise<void>;
    hashes(extension: string, revision: string): Promise<{path: string; sha256: string}[]>} = {
    directory:folder,
    data:dataFolder,
    async prepareData(extension) { await mkdir(dataFolder(extension),{recursive:true,mode:0o700}); },
    async save(extension,files) {
        const revision = revisionOf(files), target = folder(extension,revision);
        try { await copies.verify(extension,revision); return revision; } catch { /* absent or damaged: write it again */ }
        const temporary = join(root(),".new-" + randomUUID());
        try {
            for (const {path,bytes} of files) {
                const file = join(temporary,...path.split("/"));
                await mkdir(dirname(file),{recursive:true,mode:0o700});
                await writeFile(file,bytes,{mode:0o400,flag:"wx"});
            }
            await mkdir(folder(extension),{recursive:true,mode:0o700});
            await rm(target,{recursive:true,force:true});
            await rename(temporary,target);
        } finally { await rm(temporary,{recursive:true,force:true}); }
        return revision;
    },
    async verify(extension,revision) {
        let files;
        try { files = await readTree(folder(extension,revision),() => false); }
        catch (error) {
            // A copy that cannot be read is not known to differ. A link or a missing file in it is a difference.
            if (!(error instanceof ExtensionError) && !isAbsent(error)) throw error;
        }
        if (!files || revisionOf(files) !== revision)
            throw new ExtensionError("integrity","저장된 사본이 설치할 때와 다릅니다. 실행하지 않았습니다. 확장이 자기 코드 폴더에 파일을 썼을 수도 있습니다. 다른 버전으로 되돌리거나 다시 불러오세요.");
        return files;
    },
    async hashes(extension,revision) { return (await copies.verify(extension,revision)).map(({path,bytes}) => ({path,sha256:sha256(bytes)})); },
    async remove(extension,revision) {
        await rm(folder(extension,revision),{recursive:true,force:true});
        if (revision === undefined) await rm(dataFolder(extension),{recursive:true,force:true});
    },
};

/** An offline package is one JSON file: readable, without links, and every file has its own hash. */
const packageFormat = z.strictObject({format:z.literal("ccc-extension"),version:z.literal(1),revision:z.string().regex(/^[a-f0-9]{64}$/),
    files:z.array(z.strictObject({path:z.string(),sha256:z.string().regex(/^[a-f0-9]{64}$/),content:z.base64()})).min(1).max(limits.files)});
export const packageLimit = 12 * 1024 * 1024;
export function encodePackage(all: readonly SourceFile[]): string {
    // A copy that an earlier CCC made may still hold private files.
    const {files} = withoutPrivate(all);
    const text = JSON.stringify({format:"ccc-extension",version:1,revision:revisionOf(files),
        files:[...files].map(({path,bytes}) => ({path,sha256:sha256(bytes),content:Buffer.from(bytes).toString("base64")}))});
    if (text.length > packageLimit) throw new ExtensionError("package-too-large","패키지 파일은 12MB까지 만들 수 있습니다.");
    return text;
}
export function decodePackage(text: string): Content {
    if (text.length > packageLimit) throw new ExtensionError("package-too-large","패키지 파일은 12MB까지 설치할 수 있습니다.");
    let value;
    try { value = packageFormat.parse(JSON.parse(text)); }
    catch { throw new ExtensionError("package-invalid","CCC 확장 패키지 파일이 아니거나 손상되었습니다."); }
    const files = value.files.map(({path,sha256:expected,content}) => {
        checkPath(path);
        const bytes = Buffer.from(content,"base64");
        if (sha256(bytes) !== expected) throw new ExtensionError("integrity","패키지의 파일 내용이 기록된 해시와 다릅니다: " + path);
        return {path,bytes};
    });
    if (revisionOf(files) !== value.revision) throw new ExtensionError("integrity","패키지의 파일 목록이 기록된 해시와 다릅니다. 파일을 다시 받으세요.");
    // Made by an earlier CCC or by hand. Checked as a whole first.
    return withoutPrivate(files);
}

export async function readCopy(extension: string, revision: string, path: string) {
    checkPath(path);
    return readFile(join(folder(extension,revision),...path.split("/")),"utf8");
}
