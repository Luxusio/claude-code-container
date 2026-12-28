import type { BigIntStats } from "node:fs";

// The numbers of a file on Windows are larger than an ordinary number holds: two files can then look like one.
// So these take only what a look with {bigint:true} gives.

/** Whether both looks, by a path or at an open file, met the same file or folder. */
export const sameFile = (a: Pick<BigIntStats,"dev" | "ino">, b: Pick<BigIntStats,"dev" | "ino">) => a.dev === b.dev && a.ino === b.ino;
/** Another text as soon as the file at a path was replaced or written again. */
export const fileStamp = ({ino,size,mtimeNs}: BigIntStats) => [ino,size,mtimeNs].join(".");
