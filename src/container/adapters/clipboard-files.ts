import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runtimeSpawnSync } from "../../container-runtime.js";

const PROGRAMS = ["xclip", "xsel", "wl-paste", "wl-copy", "pbpaste", "ccc-open-url", "ccc-clipboard-png"];
interface ClipboardFile { source: string; place: string; mode: "755" | "644" }

/** What copy and paste needs in a container. The bridge comes last: it reads the file before it. */
function clipboardFiles(distDir: string): ClipboardFile[] {
    const scripts = join(distDir, "..", "scripts");
    return [
        ...PROGRAMS.map((name): ClipboardFile => ({ source: join(scripts, "clipboard-shims", name), place: `/usr/local/bin/${name}`, mode: "755" })),
        { source: join(scripts, "lib", "clipboard-x11-sync.sh"), place: "/usr/local/lib/ccc/clipboard-x11-sync.sh", mode: "644" },
        { source: join(scripts, "ccc-x11-bridge"), place: "/usr/local/bin/ccc-x11-bridge", mode: "755" },
    ];
}
/** A checkout on Windows may have the line ends of Windows, which no shell in a container reads. */
const content = ({ source }: ClipboardFile) => Buffer.from(readFileSync(source, "utf8").replace(/\r$/gm, ""));

/** Reads all files from one stream. A file is replaced only when its successor is complete, and one that is right already is left alone. */
export const clipboardFilesInstall = `set -u
suffix=$1; shift
stage=
trap 'if [ -n "$stage" ]; then rm -f -- "$stage"; fi' EXIT
install -d -m 755 -o root -g root /usr/local/lib/ccc && install -d -m 700 -o ccc -g ccc /run/ccc-x11-bridge || exit 1
while [ $# -gt 0 ]; do
    place=$1 size=$2 mode=$3; shift 3
    stage=$place.$suffix.new
    head -c "$size" > "$stage" && [ "$(wc -c < "$stage")" -eq "$size" ] || exit 1
    if [ -f "$place" ] && [ ! -L "$place" ] && cmp -s -- "$stage" "$place" && [ "$(stat -c %a:%U:%G -- "$place")" = "$mode:root:root" ]; then
        rm -f -- "$stage"
    else
        chown root:root "$stage" && chmod "$mode" "$stage" && mv -f -- "$stage" "$place" || exit 1
    fi
    stage=
done`;

/** Root installs the files. The bridge itself runs as the ordinary user of the container. */
export function syncClipboardShims(containerName: string, distDir: string): void {
    const there = clipboardFiles(distDir).filter(file => existsSync(file.source));
    // The bridge is of no use without the file that it reads, and the other way round.
    const bridge = there.filter(file => !file.source.includes("clipboard-shims"));
    const files = (bridge.length === 2 ? there : there.filter(file => !bridge.includes(file))).map(file => ({ ...file, bytes: content(file) }));
    if (!files.length) return;
    runtimeSpawnSync(["exec", "-i", "-u", "root", containerName, "/bin/sh", "-c", clipboardFilesInstall, "ccc-clipboard-files", randomBytes(8).toString("hex"),
        ...files.flatMap(({ place, bytes, mode }) => [place, String(bytes.length), mode])],
    { input: Buffer.concat(files.map(file => file.bytes)), stdio: ["pipe", "ignore", "ignore"], timeout: 30_000 });
}

/** Current-generation sessions require the exact installed client assets. */
export function assertClipboardClientAssetsCurrent(containerName: string, distDir: string): void {
    const files = clipboardFiles(distDir);
    let manifest: string;
    try {
        manifest = files.map(file => {
            const bytes = content(file);
            if (!bytes.length) throw new Error("Empty clipboard client asset");
            return `${createHash("sha256").update(bytes).digest("hex")}  ${file.place}\n`;
        }).join("");
    } catch { throw new Error("Clipboard client assets are unavailable; reinstall the current CCC build."); }
    // Only fixed program text is evaluated. Paths are positional data, and
    // the manifest contains hashes of shipped assets, never clipboard data.
    const check = 'for asset in "$@"; do [ -f "$asset" ] && [ -x "$asset" ] || exit 1; done; exec /usr/bin/sha256sum --check --status';
    const verified = runtimeSpawnSync(["exec", "-i", containerName, "/bin/sh", "-c", check, "ccc-clipboard-assets",
        ...files.filter(file => file.mode === "755").map(file => file.place)],
    { input: manifest, encoding: "utf8", stdio: ["pipe", "ignore", "ignore"], timeout: 15000 });
    if (verified.error || verified.status !== 0) {
        throw new Error("Clipboard client assets are not current; synchronization was refused before launching this session.");
    }
}
