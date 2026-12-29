import { setGlobalProxyFromEnv } from "node:http";

const proxy = /^(https?|all)_proxy$/i;
/** Where sessions and containers reach the servers of CCC and of the user on this computer. Node.js knows the address with colons only as it stands in a URL. */
const local = ["127.0.0.1","::1","[::1]","localhost","host.docker.internal"];

/** Sends what stays on this computer past the proxy of the user, which cannot reach it. Everything else keeps its way. */
export function withoutLocalProxy<T extends NodeJS.ProcessEnv>(env: T, windows = process.platform === "win32"): T {
    if (!Object.entries(env).some(([name,value]) => value && proxy.test(name))) return env;
    // Some programs read only one of the two names. Windows takes both for one.
    const known = Object.keys(env).filter(name => name.toLowerCase() === "no_proxy"), names = windows ? [known[0] ?? "NO_PROXY"] : ["no_proxy","NO_PROXY"];
    const either = known.map(name => env[name]).find(Boolean);
    return {...env,...Object.fromEntries(names.map(name => {
        const direct = (env[name] || either || "").split(/[\s,]+/).filter(Boolean);
        return [name,(direct.join() === "*" ? direct : [...direct,...local.filter(host => !direct.includes(host))]).join(",")];
    }))};
}

/** Node.js uses a proxy of the environment only when told to, and then does not even start with an address that it cannot read. */
export function nodeReadsProxy(env: NodeJS.ProcessEnv) {
    const addresses = Object.entries(env).filter(([name,value]) => value && /^https?_proxy$/i.test(name)).map(([,value]) => value!);
    return addresses.length > 0 && addresses.every(address => {
        try {
            const {protocol,username,password,pathname,search,hash} = new URL(address);
            decodeURIComponent(username + password);
            return (protocol === "http:" || protocol === "https:") && pathname === "/" && !search && !hash;
        } catch { return false; }
    });
}
/** Lets the requests of this process to services take the way out that the user named. What stays on this computer never does, and neither does that
 *  of the programs which it starts with this environment. Gives the way back for its own requests. */
export function useProxy(env: NodeJS.ProcessEnv = process.env): (() => void) | undefined {
    Object.assign(env,withoutLocalProxy(env));
    return nodeReadsProxy(env) ? setGlobalProxyFromEnv(env) : undefined;
}
