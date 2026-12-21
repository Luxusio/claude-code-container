import { RepositoryError } from "./records.js";

export interface Remote { url: string; key: string; name: string }
const refused = (message: string) => new RepositoryError("url-invalid",message);
const ports: Record<string,string> = {"https:":"443","http:":"80","ssh:":"22"};
/** Known to serve one repository under its web and its SSH address, in any letter case. Nobody can tell that for another host:
 *  each account and port there may serve something else. A second original costs space, a shared wrong one costs work. */
const services = ["github.com","gitlab.com","bitbucket.org"];

/** Accepts https, http, ssh, scp-like and file addresses. Everything else could run a program or carry a secret. */
export function parseRemote(text: string): Remote {
    const url = text.trim();
    // Remote helpers look like `ext::command`. A leading dash would be read as an option.
    if (!url || url.length > 2048 || /[\s\\\p{Cc}\p{Cf}]/u.test(url) || url.startsWith("-") || /^[A-Za-z0-9+.-]*::/.test(url))
        throw refused("Enter a repository address such as https://host/group/name.git.");
    let host: string, path: string, scheme: string, user = "", port = "";
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
        let parsed: URL;
        try { parsed = new URL(url); path = decodeURIComponent(parsed.pathname); }
        catch { throw refused("The repository address is not valid."); }
        scheme = parsed.protocol;
        if (!["https:","http:","ssh:","file:"].includes(scheme)) throw refused("Use an https, ssh or file address.");
        if (parsed.search || parsed.hash) throw refused("Remove everything after ? or # from the address.");
        if (parsed.password || (scheme !== "ssh:" && parsed.username)) throw refused("Do not put a login in the address. Git uses the login of this computer.");
        if (scheme === "file:" ? parsed.host !== "" : !parsed.hostname || parsed.hostname.startsWith("-") || parsed.username.startsWith("-")) throw refused("The host in the address is not valid.");
        host = parsed.hostname.toLowerCase();
        user = parsed.username;
        port = parsed.port === ports[scheme] ? "" : parsed.port;
    } else {
        const match = /^(?:([A-Za-z0-9_][A-Za-z0-9._-]*)@)?([A-Za-z0-9][A-Za-z0-9.-]+):([^:-].*)$/.exec(url);
        if (!match) throw refused("Enter a repository address such as git@host:group/name.git.");
        scheme = "ssh:";
        user = match[1] ?? "";
        host = match[2].toLowerCase();
        // Without a leading slash the path starts in the home of the account, which an ssh address writes as /~/.
        path = /^[/~]/.test(match[3]) ? match[3] : "/~/" + match[3];
    }
    const parts = path.split("/").filter(Boolean);
    if (!parts.length || parts.includes("..") || parts.includes(".")) throw refused("The address does not name a repository.");
    const last = parts.at(-1)!.replace(/\.git$/i,"");
    const name = last.replace(/[^\p{L}\p{N}._-]/gu,"-").replace(/^[.-]+/,"").slice(0,80) || "repository";
    if (scheme === "file:") return {url,key:"file/" + path.replace(/\/+$/,"").replace(/^\//,""),name};
    const service = services.includes(host) && !port && scheme !== "http:" && (scheme === "https:" || user === "git");
    // Over SSH `x.git` and a folder `x` may both exist, as on this computer. A web server treats them as one.
    if (service || scheme !== "ssh:") parts[parts.length - 1] = last;
    if (service) return {url,key:host + "/" + (parts[0] === "~" ? parts.slice(1) : parts).join("/").toLowerCase(),name};
    return {url,key:scheme + "//" + (user && user + "@") + host + (port && ":" + port) + "/" + parts.join("/"),name};
}
