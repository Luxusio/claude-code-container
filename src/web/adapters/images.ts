import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bindNativeRuntimeInvocation } from "../../container-runtime.js";
import type { PreparedDocker } from "../../execution/adapters/docker.js";
import { runDir } from "../../home-layout.js";
import { ServerError } from "../../server/adapters/errors.js";

export const maxImageBytes = 20 * 1024 * 1024;
const kept = 24 * 60 * 60 * 1000;

/** The content decides, not the type the page claims. */
function extension(bytes: Buffer) {
    const head = bytes.subarray(0,12).toString("latin1");
    if (head.startsWith("\x89PNG\r\n\x1a\n")) return ".png";
    if (head.startsWith("\xff\xd8\xff")) return ".jpg";
    if (/^GIF8[79]a/.test(head)) return ".gif";
    if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return ".webp";
    throw new ServerError("image-type","Paste a PNG, JPEG, GIF or WebP image.");
}

/** A private file per pasted image. The CLI gets its path the way a terminal hands over a dropped file. */
export function keepImage(bytes: Buffer) {
    const name = randomUUID() + extension(bytes);
    const directory = join(runDir(),"server","images");
    mkdirSync(directory,{recursive:true,mode:0o700});
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw new ServerError("state-unreadable","Expected a private directory: " + directory);
    if (process.platform !== "win32") chmodSync(directory,0o700);
    for (const old of readdirSync(directory)) try {
        if (Date.now() - lstatSync(join(directory,old)).mtimeMs > kept) unlinkSync(join(directory,old));
    } catch { /* removed by another server */ }
    const path = join(directory,name);
    writeFileSync(path,bytes,{flag:"wx",mode:0o600});
    return path;
}

const receive = `d=/tmp/ccc-images; mkdir -p "$d" && find "$d" -type f -mmin +1440 -delete 2>/dev/null; cat > "$d/$1" && chmod 644 "$d/$1"`;
/** Containers have no mount for this. The bytes travel over the input of one docker exec. */
export async function keepImageInContainer({invocation,containerId}: PreparedDocker, bytes: Buffer) {
    const name = randomUUID() + extension(bytes);
    const child = bindNativeRuntimeInvocation(invocation).spawn(["exec","-i",containerId,"/bin/sh","-c",receive,"ccc",name],{stdio:["pipe","ignore","ignore"]});
    const timer = setTimeout(() => child.kill("SIGKILL"),20000);
    const code = await new Promise<number | null>(done => {
        child.once("error",() => done(null));
        child.once("close",done);
        child.stdin?.on("error",() => { /* the exit code tells */ });
        child.stdin?.end(bytes);
    }).finally(() => clearTimeout(timer));
    if (code !== 0) throw new ServerError("image-undelivered","The image could not be copied into the container. Check that it still runs.");
    return "/tmp/ccc-images/" + name;
}
