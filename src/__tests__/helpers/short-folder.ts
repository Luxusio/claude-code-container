import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A new folder with a short name: a Unix socket path below it is limited to about 100 bytes. Windows has no such limit and no /tmp. */
export const shortFolder = (name: string) => realpathSync.native(mkdtempSync(process.platform === "win32" ? join(tmpdir(),name) : "/tmp/" + name));
