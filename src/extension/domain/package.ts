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
/** Code, pages and documents. An extension may well have a module or a screen about secrets. */
const sourceCode = /\.([cm]?[jt]sx?|vue|svelte|wasm|map|html?|css|s[ac]ss|less|mdx?|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf)$/i;
/** Scripts, sources and definitions in other languages. The extension may need them, so their names never keep them out. */
const programs = new RegExp("\\.(" + [
    "sh|bash|zsh|fish|ps1|psm1|psd1|bat|cmd|awk|applescript","py|pyi|rb|pl|pm|php|lua|r|jl","go|rs|c|h|cc|cpp|hpp|cs|m|mm|swift|java|kt|kts|scala|dart|ex|exs|erl|clj|hs|zig",
    "sql|proto|graphql|gql|thrift|avdl","node|so|dylib|dll|exe|jar|class",
].join("|") + ")$","i");
const template = /[._-](example|sample|template)(\.[a-z]+)?$/i;
const privateFolder = /^\.(ssh|aws|azure|gnupg|gcloud|kube|docker|env|secrets?|credentials?)$/i;
/** Private apart from the code in them. */
const secretFolder = /^(secrets?|credentials?)$/i;
const privateNames = [
    /^(.+)?\.env(\..+)?$/i,/^\.env[-_].+$/i,/^\.envrc$/i,
    /^\.(npmrc|yarnrc|netrc|pypirc|pgpass|htpasswd|git-credentials|vault-token|s3cfg|boto|my\.cnf)$/i,/^_netrc$/i,
    /^id_(rsa|dsa|ecdsa|ed25519)[^.]*$/i,/\.(key|p12|pfx|jks|keystore|kdbx|ppk)$/i,/^(client_secret|service[-_]account).*\.json$/i,
];
const secretName = /^(.*[-_.])?(credentials?|secrets?)(\.[^.]+)?$/i;
/** In a package only the names of plain values count: nobody can rename its files. */
const secretData = /^(.*[-_.])?(credentials?|secrets?)(\.(json|ya?ml|toml|ini|txt|csv))?$/i;
/** Published packages. Their names and folders say nothing about secrets of the user. */
const inPackages = (folders: readonly string[]) => folders.includes("node_modules");

/** The whole folder, without a look inside. */
export const isPrivateFolder = (path: string) => path.split("/").some(folder => privateFolder.test(folder));
/** By its path alone. Templates such as `.env.example` are meant for others. */
export function isPrivatePath(path: string): boolean {
    const folders = path.split("/"), name = folders.pop()!;
    if (folders.some(folder => privateFolder.test(folder))) return true;
    if (template.test(name)) return false;
    if (privateNames.some(pattern => pattern.test(name))) return true;
    if (sourceCode.test(name) || programs.test(name)) return false;
    if (inPackages(folders)) return secretData.test(name);
    return secretName.test(name) || folders.some(folder => secretFolder.test(folder));
}
const doubtfulWords = /secret|credential|passw|token(?!iz)|private|api[-_.]?key|service[-_]?account|(^|[/._-])(env|auth|login|keys?)([/._-]|$)/i;
/** Copied, but its name may stand for a secret value, so the user is told to look at it. Also a script: it often sets such values. */
export function isDoubtfulPath(path: string): boolean {
    return doubtfulWords.test(path) && !sourceCode.test(path) && !template.test(path) && !inPackages(path.split("/"));
}
const keyHeader = "-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----";
const startsWithKey = new RegExp("^\\s*" + keyHeader), hasKeyHeader = new RegExp(keyHeader);
/** On a line of its own, or with the key itself after it, as in a quoted value. A mere mention is no key. */
const holdsKey = new RegExp("^[ \\t]*" + keyHeader + "[ \\t]*$|" + keyHeader + "[^]{0,400}?[A-Za-z0-9+/]{40}","m");
/** A private key under any other name. Code that only mentions such a header is no key. */
function holdsPrivateKey({path,bytes}: SourceFile): boolean {
    if (bytes.length > 200000) return false;
    const text = new TextDecoder().decode(bytes);
    if (startsWithKey.test(text)) return true;
    if (sourceCode.test(path)) return false;
    if (/\.(pem|crt|cer)$/i.test(path)) return hasKeyHeader.test(text);
    if (/\.json$/i.test(path) && /"private_?key"\s*:\s*"-----BEGIN/i.test(text)) return true;
    return holdsKey.test(text);
}
/** Files with keys and passwords stay where they are. They get neither into a copy nor into a package. */
export function withoutPrivate(all: readonly SourceFile[]): {files: SourceFile[]; omitted: string[]} {
    const hidden = new Set(all.filter(file => isPrivatePath(file.path) || holdsPrivateKey(file)));
    return {files:all.filter(file => !hidden.has(file)),omitted:[...hidden].map(file => file.path)};
}

/** The revision is the hash of this text, so any changed, added or missing file gives another one. */
export const listing = (files: readonly {path: string; sha256: string}[]) =>
    [...files].sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0).map(f => f.sha256 + "  " + f.path + "\n").join("");
