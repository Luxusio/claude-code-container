import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cccHome } from "../state/ccc-home.mjs";
import { commandPath } from "../commands.mjs";
import { PACKAGE_ROOT } from "../context.mjs";

/** @typedef {{appium:string|null, driver:string|null, program:string|null, args:string[], cwd?:string}} AppiumInstallation */

/** The Appium that can drive a device with this driver. A driver is a package without a program, and Appium looks for it
 * in the folder in which it is started.
 * @param {string} driverPackage @returns {AppiumInstallation} */
export function appiumInstallation(driverPackage) {
    const managed = join(cccHome(), "devices/broker/appium-runtime");
    // The broker writes the marker when its installation is complete.
    const roots = [...(existsSync(join(managed, ".ccc-runtime.json")) ? [managed] : []), join(PACKAGE_ROOT, "appium-runtime"), PACKAGE_ROOT];
    for (const root of roots) {
        const entry = join(root, "node_modules/appium/index.js"), driver = join(root, "node_modules", driverPackage);
        if (existsSync(entry) && existsSync(join(driver, "package.json")))
            return { appium: entry, driver, program: process.execPath, args: [entry], cwd: root };
    }
    const appium = commandPath("appium");
    const driver = join(process.env.APPIUM_HOME || join(homedir(), ".appium"), "node_modules", driverPackage);
    return { appium, driver: existsSync(join(driver, "package.json")) ? driver : null, program: appium, args: [] };
}
