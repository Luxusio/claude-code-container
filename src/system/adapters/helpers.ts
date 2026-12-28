import { existsSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fileStamp } from "../../file-identity.js";
import { ServerError } from "../../server/adapters/errors.js";
import { helperProtocols, type Helper } from "../domain/helpers.js";

/** Refuses to start a program of an installed version that this server cannot work with.
 *  `file` is the installed copy of domain/helpers.js. The terminal owner compares its protocol itself. */
export function helperGuard(file: string, node = process.execPath) {
    const stamp = () => { try { return fileStamp(statSync(file,{bigint:true})); } catch { return undefined; } };
    const own = stamp();
    async function installed(now: string | undefined) {
        if (now === undefined) return undefined;
        // The part after ? makes Node.js read the new file instead of the one it already loaded.
        try { return (await import(/* @vite-ignore */ pathToFileURL(file).href + "?" + now) as {helperProtocols?: Partial<Record<Helper,number>>}).helperProtocols; }
        catch { return undefined; }
    }
    return async (helper: Helper) => {
        const now = stamp();
        // An update of Node.js removes the program that runs this server. The next server finds the new one.
        if (existsSync(node) && (now === own || (await installed(now))?.[helper] === helperProtocols[helper])) return;
        throw new ServerError("restart-needed","CCC나 Node.js가 새로 설치되어 지금 서버에서는 이 작업을 할 수 없습니다. 설정의 서버에서 서버를 다시 시작한 뒤 시도하세요.");
    };
}
export const requireHelper = helperGuard(fileURLToPath(new URL("../domain/helpers.js",import.meta.url)));
