/** The address without the login in it. Over HTTP the name alone can be a token. SSH needs its user name, so only a password goes. */
export function withoutLogin(address: string): string {
    return address
        .replace(/^(https?:\/\/)[^/?#]*@/i, "$1")
        .replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#@:]*):[^/?#]*@/i, "$1@");
}
