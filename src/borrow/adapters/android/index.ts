import { ServerError } from "../../../server/adapters/errors.js";
import type { Device } from "../../ports/index.js";
import { emulator } from "./emulator.js";
import { leadAndroid } from "./phone.js";
import { findSdk } from "./sdk.js";

/** Androids that begin new each time, from the emulator that Android Studio installs. */
export const android = {
    async start(gone: () => void): Promise<Device> {
        const sdk = findSdk(), own = await emulator.start(sdk,gone);
        return leadAndroid(own.adb,own.close);
    },
    /** `missing`: what the user has to do first. */
    state(): {missing?: string} {
        try { findSdk(); return {}; }
        catch (error) { if (error instanceof ServerError) return {missing:error.code}; throw error; }
    },
    /** Turns off what a server left that ended suddenly. */
    async sweep() { if (!android.state().missing && emulator.wasUsed()) await emulator.sweep(findSdk()); },
    /** After every one was closed. */
    async stop() { if (!android.state().missing && emulator.wasUsed()) await emulator.stop(findSdk()); },
};
export type Android = typeof android;
