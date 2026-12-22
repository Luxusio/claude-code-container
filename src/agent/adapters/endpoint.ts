import { readPrivateJson } from "../../private-json.js";

interface Endpoint { port: number; admin: string; pid: number; project?: string }
export function endpoint(path: string): Endpoint {
    const found = readPrivateJson(path,65536);
    if (found.kind === "missing") throw new Error("No coordinator descriptor");
    if (found.kind === "unsafe") throw new Error("Unsafe coordinator descriptor");
    const data = (found.kind === "value" ? found.value : undefined) as Endpoint | undefined;
    if (!data || !Number.isInteger(data.port) || data.port < 1 || data.port > 65535 || !/^[a-f0-9]{64}$/.test(data.admin)
        || !Number.isSafeInteger(data.pid) || data.pid <= 0) throw new Error("Invalid coordinator descriptor");
    return data;
}
