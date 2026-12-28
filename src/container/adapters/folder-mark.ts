import { realpathSync, statSync } from "node:fs";

/** Which folder it is, whatever its path is. Without the device: its number changes when a volume is mounted again. */
export interface FolderMark { inode: string; born: string }
export function folderMark(path: string): FolderMark | undefined {
    try {
        const stat = statSync(realpathSync.native(path),{bigint:true});
        return stat.isDirectory() ? {inode:String(stat.ino),born:String(stat.birthtimeNs)} : undefined;
    } catch { return undefined; }
}
export const isMark = (value: unknown): value is FolderMark =>
    typeof value === "object" && value !== null && typeof (value as FolderMark).inode === "string" && typeof (value as FolderMark).born === "string";
/** What was allowed for one folder does not hold for another one that is at its path now. */
export function isMarked(path: string, mark: FolderMark) {
    const now = folderMark(path);
    return now?.inode === mark.inode && now.born === mark.born;
}
