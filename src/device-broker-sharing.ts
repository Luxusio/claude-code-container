import { sessionLockHeld } from "@ccc/device-lab/device-lab/broker/launch/adapters/unused-broker.js";
import { locksDir } from "./home-layout.js";

/** What the device broker of this CCC needs to know about the other sessions of this user, also those of another CCC version:
 *  a broker that they may use is not stopped, and one that runs beside it ends after the last of them. */
export function deviceBrokerSharing() {
    const sessionsDirectory = locksDir();
    return { sessionsDirectory, mayReplace: () => !sessionLockHeld(sessionsDirectory, process.pid) };
}
