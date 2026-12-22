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
const privateFolder = /^\.(ssh|aws|azure|gnupg|gcloud|kube|docker)$/i;
const privateNames = [
    /^(.+)?\.env(\..+)?$/i,/^\.envrc$/i,
    /^\.(npmrc|yarnrc|netrc|pypirc|pgpass|htpasswd|git-credentials)$/i,/^_netrc$/i,
    /^id_(rsa|dsa|ecdsa|ed25519)[^.]*$/i,/\.(key|p12|pfx|jks|keystore|kdbx|ppk)$/i,
    /^(.+[-_.])?(credentials?|secrets?)(\.(json|ya?ml|toml|ini|txt))?$/i,/^(client_secret|service[-_]account).*\.json$/i,
];
/** By its path alone. Templates such as `.env.example` are meant for others. */
export function isPrivatePath(path: string): boolean {
    const folders = path.split("/"), name = folders.pop()!;
    if (folders.some(folder => privateFolder.test(folder))) return true;
    return !/\.(example|sample|template)$/i.test(name) && privateNames.some(pattern => pattern.test(name));
}
/** A private key under any other name. Code that only mentions such a header is no key. */
function holdsPrivateKey({path,bytes}: SourceFile): boolean {
    if (bytes.length > 200000) return false;
    const key = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, text = () => new TextDecoder().decode(bytes);
    if (/\.(pem|crt|cer)$/i.test(path)) return key.test(text());
    if (/\.json$/i.test(path)) return /"private_?key"\s*:\s*"-----BEGIN/i.test(text());
    return bytes[0] === 45 && text().search(key) === 0;
}
/** Files with keys and passwords stay where they are. They get neither into a copy nor into a package. */
export function withoutPrivate(all: readonly SourceFile[]): {files: SourceFile[]; omitted: string[]} {
    const hidden = new Set(all.filter(file => isPrivatePath(file.path) || holdsPrivateKey(file)));
    return {files:all.filter(file => !hidden.has(file)),omitted:[...hidden].map(file => file.path)};
}

/** The revision is the hash of this text, so any changed, added or missing file gives another one. */
export const listing = (files: readonly {path: string; sha256: string}[]) =>
    [...files].sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0).map(f => f.sha256 + "  " + f.path + "\n").join("");
