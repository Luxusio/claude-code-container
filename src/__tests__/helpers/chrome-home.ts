import { mkdirSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { temporaryHome } from "./terminal-owner.js";

/** Another home for CCC in which a real Chrome starts, without a window where that depends on a screen. */
export function homeForChrome() {
    // Chrome asks Windows and macOS for folders of the user, which have to be there too.
    const real = homedir(), home = temporaryHome();
    if (process.platform === "win32") mkdirSync(join(home,"AppData","Local"),{recursive:true});
    if (process.platform === "darwin") { mkdirSync(join(home,"Library")); symlinkSync(join(real,"Library","Keychains"),join(home,"Library","Keychains")); }
    vi.stubEnv("HOME",home);
    vi.stubEnv("USERPROFILE",home);
    vi.stubEnv("DISPLAY","");
    vi.stubEnv("WAYLAND_DISPLAY","");
    return home;
}
