import { lstatSync, readFileSync } from "fs";
import { basename, dirname, isAbsolute, join, parse, posix, relative, resolve, sep, win32 } from "path";

/**
 * @typedef {{detail?:unknown,pattern?:string,ancestorPath?:string,symlinkPath?:string,prefixPath?:string,size?:number,maxFileBytes?:number}} FilePolicyDetails
 * @typedef {{ok:false,error:string,path:string,message:string} & FilePolicyDetails} FilePolicyFailure
 * @typedef {{ok:true} | FilePolicyFailure} FilePolicyGuardResult
 * @typedef {{ok:true,path:string} | FilePolicyFailure} LocalPathResult
 * @typedef {{ok:true,path:string,size:number} | FilePolicyFailure} LocalInputPathResult
 * @typedef {{ok:true,path:string|null} | FilePolicyFailure} LocalReferencePathResult
 * @typedef {{label?:string,maxFileBytes?:number,rejectSecretName?:boolean,rejectSecretContent?:boolean}} LocalFileOptions
 * @typedef {{label?:string,platform?:string,maxLength?:number,requireAbsolute?:boolean,transport?:string}} GuestPathOptions
 */

/** Observe a property without claiming an unknown thrown value is a Node errno.
 * @param {unknown} error @param {'code'|'message'} field @returns {unknown} */
function errorProperty(error, field) {
    if (error !== null && (typeof error === "object" || typeof error === "function")) {
        if (field === "code" && "code" in error) return error.code;
        if (field === "message" && "message" in error) return error.message;
    }
    return undefined;
}

const DEFAULT_LOCAL_FILE_POLICY = {
    maxFileBytes: 16 * 1024 * 1024,
};

export const SECRET_FILE_RE = /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|id_rsa|id_dsa|id_ecdsa|id_ed25519|.*\.(?:pem|key|p12|pfx))$/i;
export const SECRET_CONTENT_PATTERNS = [
    { label: "private-key-block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
    { label: "aws-access-key-id", re: /\bAKIA[0-9A-Z]{16}\b/ },
    { label: "github-token", re: /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/ },
    { label: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
];
const SECRET_ASSIGNMENT = /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|private[_-]?key)\b(\s*[:=]\s*)(["']?)([A-Za-z0-9_./+=:@-]{12,})/gi;
/** A name of the program, such as passwordSchema or process.env.TOKEN. */
const CODE_NAME = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;

/** Whether the text gives a secret its value. Code that only hands a named value on does not. @param {string} text */
function assignsSecret(text) {
    for (const match of text.matchAll(SECRET_ASSIGNMENT)) {
        const [whole, sign, quote, value] = match;
        if (quote || !CODE_NAME.test(value)) return true;
        // KEY=value or key: value alone on its line, as in a settings file, is a literal without quotes.
        const before = text.slice(text.lastIndexOf("\n", match.index - 1) + 1, match.index);
        const after = text.slice(match.index + whole.length).split(/\r?\n/, 1)[0];
        if (!/^\s*(?:export\s+)?$/.test(before) || after.trim() !== "") continue;
        if (/\d/.test(value) || (sign === "=" && !value.includes("."))) return true;
    }
    return false;
}

/** @param {string} name the name of a file without its folder */
export function isSecretFileName(name) { return SECRET_FILE_RE.test(name); }

/** The kind of secret that the text holds, or null. @param {string} text @returns {string|null} */
export function secretContentPattern(text) {
    return SECRET_CONTENT_PATTERNS.find(({ re }) => re.test(text))?.label ?? (assignsSecret(text) ? "secret-assignment" : null);
}

/** @param {string} error @param {string} path @param {FilePolicyDetails} [extra] @returns {FilePolicyFailure} */
function fail(error, path, extra = {}) {
    return { ok: false, error, path, message: `${error}: ${path}`, ...extra };
}

/** @param {unknown} value @param {string} label @returns {LocalPathResult} */
function boundedPath(value, label) {
    if (typeof value !== "string" || value.length === 0) return fail(`missing-${label}`, "");
    if (/[\u0000-\u001f]/.test(value)) return fail(`invalid-${label}`, value);
    return { ok: true, path: resolve(value) };
}

/** @param {string} path @param {string} label @returns {FilePolicyGuardResult} */
function rejectSecretName(path, label) {
    const name = basename(path);
    if (isSecretFileName(name)) return fail(`${label}-secret-looking-file`, path);
    return { ok: true };
}

/** @param {string} path @param {string} label @returns {FilePolicyGuardResult} */
function rejectSecretContent(path, label) {
    let text;
    try {
        text = readFileSync(path, "utf8");
    } catch (error) {
        return fail(`${label}-content-scan-failed`, path, { detail: errorProperty(error, "message") });
    }
    const pattern = secretContentPattern(text);
    return pattern ? fail(`${label}-secret-content`, path, { pattern }) : { ok: true };
}

/** Links like /tmp and /var of macOS: only the administrator can make or change them, so they lead where they always do.
 * @param {{uid:number}} link @param {string} path */
function linkOfTheSystem(link, path) {
    const user = process.getuid?.();
    if (!user || link.uid !== 0) return false;
    try {
        const folder = lstatSync(dirname(path));
        return folder.isDirectory() && folder.uid === 0 && (folder.mode & 0o022) === 0;
    } catch { return false; }
}

/** @param {string} path @param {string} label @returns {FilePolicyGuardResult} */
function rejectSymlinkAncestors(path, label) {
    const resolved = resolve(path);
    const parent = dirname(resolved);
    const { root } = parse(parent);
    const rel = relative(root, parent);
    if (!rel) return { ok: true };
    let current = root;
    for (const part of rel.split(/[\\/]+/).filter(Boolean)) {
        current = join(current, part);
        try {
            const stat = lstatSync(current);
            if (stat.isSymbolicLink() && !linkOfTheSystem(stat, current)) {
                return fail(`${label}-symlink-ancestor-rejected`, path, { ancestorPath: current });
            }
        } catch (error) {
            if (errorProperty(error, "code") === "ENOENT") return { ok: true };
            return fail(`${label}-ancestor-stat-failed`, path, { ancestorPath: current, detail: errorProperty(error, "message") });
        }
    }
    return { ok: true };
}

/** @param {string} value @param {string} label @returns {FilePolicyGuardResult} */
function rejectRawSymlinkPrefixes(value, label) {
    const absoluteRaw = isAbsolute(value) ? value : `${process.cwd()}${sep}${value}`;
    const { root } = parse(absoluteRaw);
    const parts = absoluteRaw.slice(root.length).split(/[\\/]+/).filter(Boolean);
    let current = root || sep;
    for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        if (part === ".") continue;
        if (part === "..") {
            current = join(current, part);
            continue;
        }
        current = join(current, part);
        try {
            const stat = lstatSync(current);
            if (stat.isSymbolicLink() && !(index < parts.length - 1 && linkOfTheSystem(stat, current))) {
                const suffix = index === parts.length - 1 ? "symlink-rejected" : "symlink-ancestor-rejected";
                return fail(`${label}-${suffix}`, value, { symlinkPath: current, ancestorPath: current });
            }
        } catch (error) {
            if (errorProperty(error, "code") === "ENOENT") return { ok: true };
            return fail(`${label}-raw-prefix-stat-failed`, value, { prefixPath: current, detail: errorProperty(error, "message") });
        }
    }
    return { ok: true };
}

/** @param {unknown} value @param {LocalFileOptions} [options] @returns {LocalInputPathResult} */
export function validateLocalInputPath(value, options = {}) {
    const label = options.label || "local-input-path";
    const parsed = boundedPath(value, label);
    if (!parsed.ok) return parsed;
    /** @type {FilePolicyGuardResult} */
    const secret = options.rejectSecretName === false ? { ok: true } : rejectSecretName(parsed.path, label);
    if (!secret.ok) return secret;
    const rawPrefixes = typeof value === "string" ? rejectRawSymlinkPrefixes(value, label) : parsed;
    if (!rawPrefixes.ok) return rawPrefixes;
    const ancestors = rejectSymlinkAncestors(parsed.path, label);
    if (!ancestors.ok) return ancestors;
    let stat;
    try {
        stat = lstatSync(parsed.path);
    } catch (error) {
        if (errorProperty(error, "code") === "ENOENT") return fail(`${label}-does-not-exist`, parsed.path);
        return fail(`${label}-stat-failed`, parsed.path, { detail: errorProperty(error, "message") });
    }
    if (stat.isSymbolicLink()) return fail(`${label}-symlink-rejected`, parsed.path);
    if (!stat.isFile()) return fail(`${label}-not-a-file`, parsed.path);
    const maxFileBytes = Number(options.maxFileBytes ?? DEFAULT_LOCAL_FILE_POLICY.maxFileBytes);
    if (Number.isFinite(maxFileBytes) && stat.size > maxFileBytes) {
        return fail(`${label}-file-too-large`, parsed.path, { size: stat.size, maxFileBytes });
    }
    if (options.rejectSecretContent !== false) {
        const content = rejectSecretContent(parsed.path, label);
        if (!content.ok) return content;
    }
    return { ok: true, path: parsed.path, size: stat.size };
}

/** @param {unknown} value @param {LocalFileOptions} [options] @returns {LocalPathResult} */
export function validateLocalOutputPath(value, options = {}) {
    const label = options.label || "local-output-path";
    const parsed = boundedPath(value, label);
    if (!parsed.ok) return parsed;
    /** @type {FilePolicyGuardResult} */
    const secret = options.rejectSecretName === false ? { ok: true } : rejectSecretName(parsed.path, label);
    if (!secret.ok) return secret;
    const rawPrefixes = typeof value === "string" ? rejectRawSymlinkPrefixes(value, label) : parsed;
    if (!rawPrefixes.ok) return rawPrefixes;
    const ancestors = rejectSymlinkAncestors(parsed.path, label);
    if (!ancestors.ok) return ancestors;
    try {
        const stat = lstatSync(parsed.path);
        if (stat.isSymbolicLink()) return fail(`${label}-symlink-rejected`, parsed.path);
        if (!stat.isFile()) return fail(`${label}-not-a-file`, parsed.path);
    } catch (error) {
        if (errorProperty(error, "code") !== "ENOENT") return fail(`${label}-stat-failed`, parsed.path, { detail: errorProperty(error, "message") });
    }
    return { ok: true, path: parsed.path };
}

/** @param {unknown} value @param {LocalFileOptions} [options] @returns {LocalReferencePathResult} */
export function validateLocalReferencePath(value, options = {}) {
    if (value === undefined || value === null || value === "") return { ok: true, path: null };
    const label = options.label || "local-reference-path";
    const parsed = boundedPath(value, label);
    if (!parsed.ok) return parsed;
    const rawPrefixes = typeof value === "string" ? rejectRawSymlinkPrefixes(value, label) : parsed;
    if (!rawPrefixes.ok) return rawPrefixes;
    const ancestors = rejectSymlinkAncestors(parsed.path, label);
    if (!ancestors.ok) return ancestors;
    try {
        const stat = lstatSync(parsed.path);
        if (stat.isSymbolicLink()) return fail(`${label}-symlink-rejected`, parsed.path);
        if (!stat.isFile()) return fail(`${label}-not-a-file`, parsed.path);
    } catch (error) {
        if (errorProperty(error, "code") !== "ENOENT") return fail(`${label}-stat-failed`, parsed.path, { detail: errorProperty(error, "message") });
    }
    return { ok: true, path: parsed.path };
}

/** @param {string} value @param {string} platform */
function pathSegments(value, platform) {
    const normalized = platform === "windows" ? String(value).replace(/\//g, "\\") : String(value);
    return normalized.split(platform === "windows" ? /\\+/ : /\/+/).filter(Boolean);
}

/** @param {string} value @param {string} platform */
function hasTraversal(value, platform) {
    return pathSegments(value, platform).some((segment) => segment === "..");
}

/** @param {string} value @param {string} platform */
function isGuestAbsolute(value, platform) {
    if (platform === "windows") {
        return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(value);
    }
    return posix.isAbsolute(value);
}

/** @param {string} value @param {string} platform */
function normalizeGuestPath(value, platform) {
    if (platform === "windows") return win32.normalize(String(value).replace(/\//g, "\\"));
    return posix.normalize(String(value));
}

/** @param {string} path @param {string} label @returns {FilePolicyGuardResult} */
function rejectScpUnsafe(path, label) {
    if (/[\s'"`$;&|<>(){}[\]*?!]/.test(path) || path.includes(":")) {
        return fail(`${label}-scp-unsafe-path`, path);
    }
    return { ok: true };
}

/** @param {unknown} value @param {GuestPathOptions} [options] @returns {LocalPathResult} */
export function validateGuestPath(value, options = {}) {
    const label = options.label || "guest-path";
    const platform = options.platform === "windows" ? "windows" : "posix";
    if (typeof value !== "string" || value.length === 0) return fail(`missing-${label}`, "");
    if (value.length > Number(options.maxLength ?? 4096)) return fail(`${label}-too-long`, value);
    if (/[\u0000-\u001f]/.test(value)) return fail(`invalid-${label}`, value);
    if (platform === "windows" && /^\\\\[?.][\\/]/.test(value)) {
        return fail(`${label}-device-namespace-rejected`, value);
    }
    if (platform === "posix" && value.includes("\\")) return fail(`${label}-invalid-separator`, value);
    if (options.requireAbsolute !== false && !isGuestAbsolute(value, platform)) {
        return fail(`${label}-not-absolute`, value);
    }
    if (hasTraversal(value, platform)) return fail(`${label}-traversal-rejected`, value);
    const normalized = normalizeGuestPath(value, platform);
    if (options.transport === "scp") {
        const scp = rejectScpUnsafe(normalized, label);
        if (!scp.ok) return scp;
    }
    return { ok: true, path: normalized };
}
