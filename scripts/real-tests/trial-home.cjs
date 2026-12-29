"use strict";
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

/** The environment of a trial user whose home is this folder. HOME alone does not do it: Windows reads USERPROFILE, and programs there keep
 *  their settings where APPDATA and LOCALAPPDATA say. With CCC_TEST_HOME every part of CCC refuses a home outside of the folder. */
function trialHome(folder) {
    const env = { HOME: folder, USERPROFILE: folder, APPDATA: join(folder, "AppData", "Roaming"), LOCALAPPDATA: join(folder, "AppData", "Local"), CCC_TEST_HOME: folder };
    // Every home folder of Windows has them, and background jobs of PowerShell fail without.
    if (process.platform === "win32") for (const place of [env.APPDATA, env.LOCALAPPDATA]) mkdirSync(place, { recursive: true });
    return env;
}
/** What Claude Code notes when its user answers that they trust these folders. CCC starts a job of Claude on the computer only in such a folder. */
function trustFolders(home, ...folders) {
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: Object.fromEntries(folders.map(folder => [folder.replaceAll("\\", "/"), { hasTrustDialogAccepted: true }])) }));
}
module.exports = { trialHome, trustFolders };
