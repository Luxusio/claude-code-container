import { it } from "vitest";
import { hold, imported, sources } from "./guard.js";

/** Folders and packages whose purpose it is to reach the computer. */
const outside = /(^|\/)(adapters|backends)\/|^packages\/(safe-files|environment-local)\/|^packages\/hyper-v\/src\/low-level\/|^packages\/plugin-sdk\/example\/|^device-lab-mcp\/scripts\//;
const files = sources("src","packages","device-lab-mcp","desktop/src").filter(file => !outside.test(file));
const once = <T>(found: Iterable<T>) => [...found].slice(0,1);

it("reads and writes files only in adapters",() => hold("imports-files",{
    rule:"Reach files in an adapter, and files of a folder that a container can write through @ccc/safe-files.",files,
    find:tree => once(imported(tree,"fs","fs/promises")).map(({node}) => ({symbol:"fs",node})),
}));
it("starts programs only in adapters",() => hold("imports-programs",{
    rule:"Start programs in an adapter.",files,
    find:tree => once(imported(tree,"child_process")).map(({node}) => ({symbol:"child_process",node})),
}));
