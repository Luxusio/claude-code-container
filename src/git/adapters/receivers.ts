import { chmodSync, existsSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ServerError } from "../../server/adapters/errors.js";
import { freeze, type Seen } from "./frozen.js";
import { commandsOf, hooksOf, quoted, slashes } from "./hooks.js";
import { askedLinks, closed, straysIn } from "./links.js";
import { asking, type Plan } from "./plan.js";
import { shownHooks } from "./repository.js";
import { read, strayText } from "./run.js";
import { commandsIn, notAllowed, settingsOf } from "./settings.js";

/**
 * A push to a repository on this computer: Git then also runs its hooks and the filters of its settings here, and a session
 * can have written those too. So they follow the same rule as those of the repository that sends.
 */

const windows = process.platform === "win32", drive = /^[a-z]:/i;
/** The path in an address that Git does not reach through another computer. Undefined: it does. */
function pathOf(address: string) {
    const file = /^file:\/\/(.*)$/is.exec(address)?.[1];
    if (file !== undefined) {
        const path = decodeURIComponent(file), rest = path.startsWith("/") || drive.test(path) ? path : "//" + path;
        return windows ? rest.replace(/^\/(?=[a-z]:)/i,"") : rest;
    }
    const isOther = /^[a-z][a-z0-9+.-]*:\/\//i.test(address) || (/^[^/\\]+:/.test(address) && !(windows && drive.test(address)));
    return isOther ? undefined : address.replace(/^~(?=\/|$)/,homedir());
}
/** Where Git looks for a repository at this path, in its order. */
const placeAt = (path: string) => existsSync(join(path,".git")) ? path : existsSync(join(path,"HEAD")) ? path : existsSync(join(path + ".git","HEAD")) ? path + ".git" : undefined;
/** The only programs in the settings of the other side that a push can start. All others stay invisible. */
const started = /^(filter|hook|core\.alternaterefscommand)\b/;

/** The repository behind an address, if it is on this computer. */
export async function receiverAt(address: string, cwd: string): Promise<Seen | undefined> {
    const path = pathOf(address);
    if (path === undefined) return undefined;
    const unreadable = () => new ServerError("not-readable","원격이 이 컴퓨터의 폴더인데, 그 폴더의 저장소를 읽을 수 없습니다: " + path);
    const place = placeAt(resolve(cwd,path)), settings = place && await settingsOf(place);
    if (!settings) throw unreadable();
    const folder = realpathSync(place), {out,code} = await read({cwd:folder},["rev-parse","--path-format=absolute","--git-dir","--git-common-dir"],{codes:[0,128]});
    const [directory,common] = out.toString("utf8").trimEnd().split("\n");
    if (code !== 0 || !common) throw unreadable();
    const gitDir = realpathSync(directory), commonDir = realpathSync(common);
    return {cwd:folder,gitDir,commonDir,settings,hooks:hooksOf(settings,folder,commonDir,gitDir),refused:notAllowed(commonDir,commandsIn(settings))};
}
/** Undefined: the user has allowed everything that a push would start or change there. */
export function objection(seen: Seen, unattended: boolean): Plan | undefined {
    const {commonDir,hooks,refused} = seen, strays = straysIn(seen), links = askedLinks(strays);
    if (!links) return {preview:{ids:{},facts:{},warnings:[],blocked:{code:"not-permitted",message:strayText(strays.find(({to}) => to === undefined)!)}}};
    const commands = refused.filter(([key]) => started.test(key)), scripts = notAllowed(commonDir,commandsOf(hooks)), all = [...links.settings,...commands,...scripts];
    if (!all.length) return undefined;
    return asking(commonDir,all,["받는 저장소: " + commonDir,...links.lines,...commands.map(([key,value]) => key + " = " + value),...shownHooks(scripts)],
        "이 컴퓨터의 폴더로 보내는 원격입니다. 그 폴더의 저장소가 push를 받을 때 이 컴퓨터에서 실행하는 훅이나 명령이 있습니다. "
            + (unattended ? "보낸 것은 없습니다. Git 패널에서 이 원격으로 Push를 누르면 내용을 확인하고 허용할 수 있습니다." : "내용을 확인하고 허용하면 다음부터 묻지 않습니다."));
}
/** Receives with exactly what was looked at, and in no other folder. `option` belongs to `git push`. */
export function receiving(seen: Seen) {
    const look = () => closed(seen,stray => new ServerError("not-permitted",strayText(stray),{path:stray.path}));
    // Without the right to make links on Windows, the private folder would only have copies of the files that a push writes.
    const {isReal:isDirect,done,place} = freeze(seen,["update-ref"],true), program = join(place,"receive-pack");
    // To update the files of its working copy Git derives their folder from the place of the settings. Then only the hooks are private.
    const isUpdated = seen.settings.own.some(([key,value]) => key === "receive.denycurrentbranch" && value.toLowerCase() === "updateinstead");
    const isReal = isUpdated || isDirect;
    const common = isReal ? "" : "GIT_COMMON_DIR=" + quoted(slashes(place)) + " ", options = isReal ? "-c " + quoted("core.hooksPath=" + slashes(join(place,"hooks"))) + " " : "";
    try {
        look();
        writeFileSync(program,`#!/bin/sh\n${common}exec git ${options}receive-pack ${quoted(slashes(seen.gitDir))}\n`,{mode:0o700});
        chmodSync(program,0o700);
    } catch (error) { done(); throw error; }
    return {option:"--receive-pack=" + quoted(slashes(program)),done};
}
