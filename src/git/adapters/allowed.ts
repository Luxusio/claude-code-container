import { createHash } from "node:crypto";
import { z } from "zod";
import { nativeFolders } from "../../project/adapters/folders.js";
import { ServerError } from "../../server/adapters/errors.js";
import { jsonStore } from "../../server/adapters/json-store.js";
import { digest } from "./files.js";
import { isHook } from "./hooks.js";
import type { Setting } from "./settings.js";

/** By the shared Git directory: a digest of each setting that the user has allowed there. */
const store = jsonStore<Record<string,string>>({file:"git/trust.json",version:1,initial:() => ({}),schema:z.record(z.string(),z.string())});
/** The directory itself and not its path, where another repository can be later. Undefined if it cannot be read: then nothing is allowed. */
function permissionKey(common: string) {
    const found = nativeFolders.observe(common);
    return found && digest("directory",found.inode,found.born);
}
export function permitted(common: string) {
    const key = permissionKey(common);
    return new Set(key ? store.read()[key]?.split(" ") : []);
}
export const commandsId = (commands: Setting[]) => digest(...commands.flat() as string[]);
/** A session can make as many files as it wants, so for a hook, a link or a command of a rebase only the whole hash counts. */
const permission = (command: Setting) => isHook(command) || command[0].startsWith("\0") ? createHash("sha256").update(command[0] + "\0" + command[2]).digest("hex") : commandsId([command]);
/** Working copies of one repository can have different commands, so each one is remembered on its own. */
export function notAllowed(common: string, commands: Setting[]) {
    if (!commands.length) return [];
    const known = permitted(common);
    return commands.filter(command => !known.has(permission(command)));
}
export function trust(common: string, commands: Setting[]) {
    const key = permissionKey(common);
    if (!key) throw new ServerError("not-readable","저장소의 .git 폴더를 읽을 수 없어 허용을 저장하지 못했습니다.");
    store.update(all => { all[key] = [...new Set([...all[key]?.split(" ") ?? [],...commands.map(permission)])].join(" "); });
}
