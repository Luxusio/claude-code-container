import { ExtensionError } from "./errors.js";

/** One regular file. Links and other file types never get this far. */
export interface SourceFile { path: string; bytes: Uint8Array }
export const limits = {files:2000,bytes:20 * 1024 * 1024};

/** Relative, portable and inside the extension, on every supported system. */
export function checkPath(path: string) {
    const parts = path.split("/");
    if (!path || path.length > 400 || path.normalize("NFC") !== path || /[\u0000-\u001f\u007f\\:*?"<>|]/.test(path)
        || parts.some(part => !part || part === "." || part === ".." || /[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)))
        throw new ExtensionError("package-unsafe","사용할 수 없는 파일 경로입니다: " + JSON.stringify(path.slice(0,120)));
}
export function checkFiles(files: readonly {path: string; size: number}[]) {
    const seen = new Set<string>();
    let total = 0;
    for (const {path,size} of files) {
        checkPath(path);
        const key = path.toLowerCase();
        if (seen.has(key)) throw new ExtensionError("package-unsafe","같은 이름의 파일이 두 번 있습니다: " + path);
        seen.add(key);
        total += size;
    }
    if (files.length > limits.files || total > limits.bytes)
        throw new ExtensionError("package-too-large","파일 " + limits.files + "개, 20MB까지 설치할 수 있습니다. 필요한 코드만 묶어 주세요.");
}
/** The revision is the hash of this text, so any changed, added or missing file gives another one. */
export const listing = (files: readonly {path: string; sha256: string}[]) =>
    [...files].sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0).map(f => f.sha256 + "  " + f.path + "\n").join("");
