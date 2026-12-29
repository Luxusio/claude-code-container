/** Longer than what any browser sends before its first answer. */
const longest = 256 * 1024;
const complete = (bytes: Buffer, at: number, length: number) => { if (at + length > bytes.length) throw new RangeError("Incomplete."); return bytes.subarray(at,at + length); };

/** The server name of a TLS ClientHello, RFC 8446 4.1.2 and RFC 6066 3. */
function ofTls(bytes: Buffer): string | undefined {
    // It can be spread over several records.
    const parts: Buffer[] = [];
    let size = 0, wanted = 4;
    for (let at = 0; size < wanted;) {
        const head = complete(bytes,at,5);
        if (head[0] !== 22) return undefined;
        const part = complete(bytes,at + 5,head.readUInt16BE(3));
        if (!part.length) return undefined;
        parts.push(part);
        size += part.length;
        at += 5 + part.length;
        const start = Buffer.concat(parts);
        if (start[0] !== 1) return undefined;
        if (size >= 4) wanted = 4 + start.readUIntBE(1,3);
        if (wanted > longest) return undefined;
    }
    const hello = Buffer.concat(parts).subarray(4,wanted);
    // Version and random number, then three lists with their lengths.
    let at = 34;
    at += 1 + hello.readUInt8(at);
    at += 2 + hello.readUInt16BE(at);
    at += 1 + hello.readUInt8(at);
    const end = at + 2 + hello.readUInt16BE(at);
    for (at += 2; at + 4 <= end;) {
        const kind = hello.readUInt16BE(at), length = hello.readUInt16BE(at + 2);
        // Server name: the length of the list, the kind of the name, its length.
        if (kind === 0) return hello.subarray(at + 9,at + 9 + hello.readUInt16BE(at + 7)).toString("latin1");
        at += 4 + length;
    }
    return undefined;
}
/** The name that whoever connects uses for this computer, as its first bytes say it: HTTP or TLS. `more`: they do not say it yet. Browsers use a
 *  connection only for one name. */
export function askedName(bytes: Buffer): {name?: string} | "more" {
    if (bytes[0] === 22) {
        try { return {name:ofTls(bytes)?.toLowerCase()}; }
        catch (error) {
            if (!(error instanceof RangeError)) throw error;
            return bytes.length > longest ? {} : "more";
        }
    }
    const text = bytes.toString("latin1"), end = text.indexOf("\r\n\r\n");
    // No request begins like this.
    if (!/^[A-Z]*( |$)/.test(text.slice(0,20)) || end < 0 && bytes.length > longest) return {};
    if (end < 0) return "more";
    const hosts = text.slice(0,end).split("\r\n").slice(1).filter(line => /^host:/i.test(line));
    return hosts.length === 1 ? {name:hosts[0].slice(5).trim().replace(/:\d+$/,"").toLowerCase()} : {};
}
