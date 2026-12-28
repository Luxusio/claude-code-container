import { lstatSync, mkdirSync } from "node:fs";

/** For folders of the user that a container was made with. The engine would make one that is gone anew for root, who then keeps the user out of it. */
export function keepOwnFolders(paths: readonly string[]): void {
    for (const path of paths) if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { recursive: true, mode: 0o700 });
}
