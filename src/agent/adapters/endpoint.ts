import { lstatSync, readFileSync } from "node:fs";

interface Endpoint { port: number; admin: string; pid: number; project?: string }
export function endpoint(path: string): Endpoint {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 65536 || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid()))
        throw new Error("Unsafe coordinator descriptor");
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (!Number.isInteger(data.port) || data.port < 1 || data.port > 65535 || !/^[a-f0-9]{64}$/.test(data.admin)
        || !Number.isSafeInteger(data.pid) || data.pid <= 0) throw new Error("Invalid coordinator descriptor");
    return data;
}
