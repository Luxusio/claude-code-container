import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { featureDirectory } from "../../server/adapters/json-store.js";
import { imageKind, pieceLimits, TaskError } from "../domain/index.js";

const name = /^[0-9a-f]{64}\.(png|jpeg|webp|gif)$/;
const folderOf = (project: string) => {
    if (!/^[0-9a-f-]{36}$/.test(project)) throw new Error("Invalid project.");
    return join(featureDirectory("tasks"),"images",project);
};
const inside = (folder: string, path: string) => { const way = relative(folder,path); return way !== "" && way !== ".." && !way.startsWith(".." + sep) && !isAbsolute(way); };

/** Copies pictures of a session, so that they stay when its folder goes. Only files below a `root`, also after links were followed. `below`: where the session works in it. */
export const taskImages = {
    copy(project: string, folders: {root: string; below?: string}[], file: string) {
        const refuse = (why: string) => new TaskError("invalid",why + ": " + file.slice(0,200));
        for (const {root:folder,below = "."} of folders) {
            let root: string, path: string;
            try { root = realpathSync(folder); path = realpathSync(resolve(root,below,file)); } catch { continue; }
            if (!inside(root,path)) continue;
            // Not a pipe, which would never end, and not a link that was put there meanwhile.
            const handle = openSync(path,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
            let bytes: Buffer;
            try {
                const {size} = fstatSync(handle);
                if (!fstatSync(handle).isFile()) throw refuse("This is no file");
                if (size > pieceLimits.imageBytes) throw refuse("An image may have at most " + pieceLimits.imageBytes / 1024 / 1024 + " MB");
                bytes = readFileSync(handle);
            } finally { closeSync(handle); }
            const kind = imageKind(bytes);
            if (!kind) throw refuse("Only PNG, JPEG, WebP and GIF can be shown");
            const image = createHash("sha256").update(bytes).digest("hex") + "." + kind, to = folderOf(project);
            mkdirSync(to,{recursive:true,mode:0o700});
            writeFileSync(join(to,image),bytes,{mode:0o600});
            return image;
        }
        throw refuse("There is no such file in the folder of this session. Give a path relative to it");
    },
    read(project: string, image: string) {
        const kind = name.exec(image)?.[1];
        if (!kind) return undefined;
        try { return {type:"image/" + kind,data:readFileSync(join(folderOf(project),image)).toString("base64")}; } catch { return undefined; }
    },
    /** Removes what no task shows any more. */
    keep(project: string, used: ReadonlySet<string>) {
        const folder = folderOf(project);
        let there: string[];
        try { there = readdirSync(folder); } catch { return; }
        for (const image of there) if (name.test(image) && !used.has(image)) rmSync(join(folder,image),{force:true});
    },
};
