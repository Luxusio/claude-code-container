import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { runDir } from "../../home-layout.js";

/** What was told about the container of each name. Only the last one, so it does not grow with every new container. */
const file = () => join(runDir(), "container-notes.json");

/** Not again until something else is to be told about this container. */
export function tellOnce(name: string, id: string, note: string | undefined) {
    let told: Record<string, unknown> = {};
    try {
        const saved: unknown = JSON.parse(readFileSync(file(), "utf8"));
        if (saved && typeof saved === "object" && !Array.isArray(saved)) told = saved as Record<string, unknown>;
    } catch { /* Nothing was told yet, or it is told again. */ }
    const now = note && `${id} ${note}`;
    if (told[name] === now) return;
    if (note) console.error(`[ccc] ${note}`);
    const { [name]: _before, ...others } = told;
    try { writeJsonFileAtomically(file(), !now ? others : { ...others, [name]: now }); }
    catch { /* A disk that is full is no reason to refuse the start. */ }
}
