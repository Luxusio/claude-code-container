/** Outside addresses that a view of a plugin may use, as it declares them (MCP Apps). */
export interface ViewDomains { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[]; baseUriDomains?: string[] }

/** Only complete origins of other computers. `localhost` would be another computer on every device that shows the view. */
export function isViewDomain(value: string) {
    const [,host = ""] = /^(?:https|wss):\/\/((?:\*\.)?(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*)(?::\d{1,5})?$/.exec(value) ?? [];
    return host !== "" && !/(^|\.)(localhost|local|internal|test)$/.test(host);
}
