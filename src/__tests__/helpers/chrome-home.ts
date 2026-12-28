import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { temporaryHome } from "./terminal-owner.js";

/** Another home for CCC in which a real Chrome starts, without a window where that depends on a screen. */
export function homeForChrome() {
    // Chrome asks Windows and macOS for folders of the user, which have to be there too.
    const home = temporaryHome();
    if (process.platform === "win32") mkdirSync(join(home,"AppData","Local"),{recursive:true});
    if (process.platform === "darwin") {
        // Chrome keeps the key for its cookies in the keychain. An open one of its own needs nobody who unlocks it, and leaves that of the user alone.
        for (const name of ["Keychains","Preferences"]) mkdirSync(join(home,"Library",name),{recursive:true});
        const keychain = join(home,"Library","Keychains","login.keychain-db"), security = (...args: string[]) => execFileSync("/usr/bin/security",args,{env:{...process.env,HOME:home}});
        security("create-keychain","-p","",keychain);
        security("list-keychains","-d","user","-s",keychain);
        security("default-keychain","-d","user","-s",keychain);
        security("set-keychain-settings",keychain);
        security("unlock-keychain","-p","",keychain);
    }
    vi.stubEnv("HOME",home);
    vi.stubEnv("USERPROFILE",home);
    vi.stubEnv("DISPLAY","");
    vi.stubEnv("WAYLAND_DISPLAY","");
    return home;
}
