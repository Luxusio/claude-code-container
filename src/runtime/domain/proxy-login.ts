const PROXY_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "CONTAINER_PROXY", "http_proxy", "https_proxy", "all_proxy"] as const;
type ProxyKey = typeof PROXY_KEYS[number];
type ProxySelectors = Readonly<Record<ProxyKey, string | null>>;

/** Up to the last @, because a password that nobody encoded may hold one too, or a slash. */
const addressOf = (proxy: string): string => proxy.replace(/^([a-z][a-z0-9+.-]*:\/\/)?.*@/i, "$1");

/** What a file may keep. Another login at the same proxy still means the same engine. The same object if there is no login in it. */
export function withoutProxyLogins<T extends ProxySelectors>(selectors: T): T {
    const kept = PROXY_KEYS.flatMap(key => {
        const value = selectors[key], address = value === null ? null : addressOf(value);
        return address === value ? [] : [[key, address] as const];
    });
    return kept.length ? { ...selectors, ...Object.fromEntries(kept) } : selectors;
}

/** The proxy with the login that the environment has for the same address now. */
export function withPresentLogin(key: string, kept: string, present: (key: string) => string | undefined): string {
    if (!PROXY_KEYS.some(proxy => proxy === key)) return kept;
    return [key, ...PROXY_KEYS].map(present).find(value => value !== undefined && value !== kept && addressOf(value) === kept) ?? kept;
}
