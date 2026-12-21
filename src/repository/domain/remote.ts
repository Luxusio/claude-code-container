import { RepositoryError } from "./records.js";

export interface Remote { url: string; key: string; name: string }
const refused = (message: string) => new RepositoryError("url-invalid",message);
const ports: Record<string,string> = {"https:":"443","http:":"80"};

/** Accepts https, http, ssh, scp-like and file addresses. Everything else could run a program or carry a secret. */
export function parseRemote(text: string): Remote {
    const url = text.trim();
    // Remote helpers look like `ext::command`. A leading dash would be read as an option.
    if (!url || url.length > 2048 || /[\s\\\p{Cc}\p{Cf}]/u.test(url) || url.startsWith("-") || /^[A-Za-z0-9+.-]*::/.test(url))
        throw refused("Enter a repository address such as https://host/group/name.git.");
    let host: string, path: string;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
        let parsed: URL;
        try { parsed = new URL(url); path = decodeURIComponent(parsed.pathname); }
        catch { throw refused("The repository address is not valid."); }
        const scheme = parsed.protocol;
        if (!["https:","http:","ssh:","file:"].includes(scheme)) throw refused("Use an https, ssh or file address.");
        if (parsed.search || parsed.hash) throw refused("Remove everything after ? or # from the address.");
        if (parsed.password || (scheme !== "ssh:" && parsed.username)) throw refused("Do not put a login in the address. Git uses the login of this computer.");
        if (scheme === "file:" ? parsed.host !== "" : !parsed.hostname || parsed.hostname.startsWith("-") || parsed.username.startsWith("-")) throw refused("The host in the address is not valid.");
        // The SSH and web ports of one server differ, so only an unusual web port tells servers apart.
        host = scheme === "file:" ? "file" : parsed.hostname.toLowerCase() + (scheme !== "ssh:" && parsed.port && parsed.port !== ports[scheme] ? ":" + parsed.port : "");
    } else {
        const match = /^(?:([A-Za-z0-9_][A-Za-z0-9._-]*)@)?([A-Za-z0-9][A-Za-z0-9.-]+):([^:-].*)$/.exec(url);
        if (!match) throw refused("Enter a repository address such as git@host:group/name.git.");
        host = match[2].toLowerCase();
        path = match[3];
    }
    const parts = path.split("/").filter(Boolean);
    if (!parts.length || parts.includes("..") || parts.includes(".")) throw refused("The address does not name a repository.");
    // A local bare repository `x.git` and a folder `x` may both exist. A server treats them as one.
    if (host !== "file") parts.push(parts.pop()!.replace(/\.git$/i,""));
    const joined = host === "file" ? path.replace(/\/+$/,"") : parts.join("/");
    const name = parts.at(-1)!.replace(/\.git$/i,"").replace(/[^\p{L}\p{N}._-]/gu,"-").replace(/^[.-]+/,"").slice(0,80) || "repository";
    return {url,key:host + "/" + (host === "github.com" ? joined.toLowerCase() : joined).replace(/^\//,""),name};
}
