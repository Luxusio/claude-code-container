import { ServerError } from "../../../server/adapters/errors.js";
import type { Device } from "../../ports/index.js";
import { emulator } from "./emulator.js";
import { leadAndroid } from "./phone.js";
import { findSdk } from "./sdk.js";

/** Androids that begin new each time, from the emulator that Android Studio installs. */
export const android = {
    async start(gone: () => void, left?: AbortSignal): Promise<Device> {
        const sdk = findSdk(), own = await emulator.start(sdk,gone,left);
        return leadAndroid(own.link,own.close);
    },
    /** `missing`: what the user has to do first. */
    state(): {missing?: string} {
        try { findSdk(); return {}; }
        catch (error) { if (error instanceof ServerError) return {missing:error.code}; throw error; }
    },
    stop:() => emulator.stop(),
    /** Turns off what a server left that ended suddenly. */
    async sweep() { if (emulator.wasUsed()) await emulator.sweep(); },
};
export type Android = typeof android;
