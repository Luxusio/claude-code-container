import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Guide, example, types and check for authors, as shipped with this CCC. Absent when it runs from its sources. */
export function kit(): string | undefined {
    const folder = fileURLToPath(new URL("../../packages/extension-sdk",import.meta.url));
    return existsSync(folder + "/check.mjs") ? folder : undefined;
}
