import { homedir } from "os";
import { isAbsolute, join, relative } from "path";

/** ~/.ccc of the user. Every place that names it asks here.
 *
 * A test gives CCC another home and names its folder in CCC_TEST_HOME too. Where HOME alone did not reach a program, because it
 * was lost on the way or because Windows reads USERPROFILE, the program stops here before it writes to the home of a real person.
 * @returns {string} */
export function cccHome() {
    const home = homedir(), trial = process.env.CCC_TEST_HOME;
    if (trial) {
        const below = relative(trial, home);
        if (/^\.\.(?:[\\/]|$)/.test(below) || isAbsolute(below)) throw new Error(`CCC_TEST_HOME is ${trial}, but the home folder is ${home}. CCC stops, so that a test does not change the files of a real user. Outside of a test, unset CCC_TEST_HOME.`);
    }
    return join(home, ".ccc");
}
