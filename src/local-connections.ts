const proxy = /^(https?|all)_proxy$/i;
/** Where sessions and containers reach the servers of CCC and of the user on this computer. */
const local = ["127.0.0.1","::1","localhost","host.docker.internal"];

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
