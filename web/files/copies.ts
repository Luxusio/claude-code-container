import { folderName } from "../app/dom";
import type { Checkout } from "../app/store";

/** A working copy by the name of its folder. By the whole path only if another one has the same name. */
export const copyName = (all: Checkout[], own: Checkout) => {
    const name = folderName(own.path), shared = all.some(c => c !== own && folderName(c.path) === name);
    return shared ? own.path : name;
};
