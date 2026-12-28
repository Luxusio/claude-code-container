/** An address of a Git repository that everybody may see: without a password or token in it. */
export function isRepositoryAddress(address: string): boolean {
    if (address.length > 1000 || /[\s\u0000-\u0020\u007f]/.test(address)) return false;
    if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s\\]+$/.test(address)) return true;
    if (!URL.canParse(address)) return false;
    const {protocol,hostname,username,password} = new URL(address);
    return ["https:","http:","ssh:"].includes(protocol) && !!hostname && !hostname.startsWith("-") && !password && (protocol === "ssh:" || !username);
}
