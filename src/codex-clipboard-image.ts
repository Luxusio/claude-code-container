import { request as httpRequest, type ClientRequest, type IncomingMessage } from "http";
import { basename, dirname, join, posix } from "path";
import { lstatSync, readdirSync } from "fs";
import { createBelow, makeFolders, removeBelow, replaceBelow, within } from "@ccc/safe-files";
import { createCodexClipboardImageAttachment } from "./tooling/application/tool-session/codex-clipboard-image.js";
import type { ClipboardImageAttachmentResult } from "./tooling/domain/tool-session/codex-clipboard-image.js";

export { CODEX_CLIPBOARD_IMAGE_PROMPT, injectCodexClipboardImageArgs } from "./tooling/domain/tool-session/codex-clipboard-image.js";
export type { ClipboardImageAttachmentResult } from "./tooling/domain/tool-session/codex-clipboard-image.js";

export async function readClipboardImagePng(
    clipboardUrl: string,
    clipboardToken: string,
): Promise<Buffer | null> {
    return new Promise((resolve) => {
        let settled = false;
        let req: ClientRequest | undefined;
        let response: IncomingMessage | undefined;
        let deadline: ReturnType<typeof setTimeout> | undefined;
        const finish = (image: Buffer | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(deadline);
            response?.destroy();
            req?.destroy();
            resolve(image);
        };
        req = httpRequest(
            `${clipboardUrl}/clipboard/image/png`,
            {
                headers: { Authorization: `Bearer ${clipboardToken}` },
            },
            (res) => {
                response = res;
                res.on("error", () => finish(null));
                res.on("aborted", () => finish(null));
                res.on("close", () => finish(null));
                if (settled) { res.destroy(); return; }
                const chunks: Buffer[] = [];
                res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
                res.on("end", () => {
                    if (res.statusCode !== 200 || !res.complete) {
                        finish(null);
                        return;
                    }
                    const body = Buffer.concat(chunks);
                    finish(body.length > 0 ? body : null);
                });
            },
        );
        req.on("error", () => finish(null));
        req.on("close", () => { if (!response) finish(null); });
        // This optional prelaunch attachment must not hold up interactive
        // startup indefinitely, including when a response stalls after headers.
        deadline = setTimeout(() => finish(null), 5000);
        req.end();
    });
}

/** Long enough for every session that may still name one of them. */
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** The pictures are of the clipboard and not of the project: Git does not see them, and old ones go. */
function keepPrivate(projectPath: string, folder: string): void {
    try { createBelow(projectPath, posix.join(folder, ".gitignore"), "*\n"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    try {
        const old = within(projectPath, folder, ({ at }) => readdirSync(at).filter(name => /^clipboard-\d+\.png$/.test(name)
            && Date.now() - lstatSync(join(at, name)).mtimeMs > KEPT_MS));
        for (const name of old) removeBelow(projectPath, posix.join(folder, name));
    } catch { /* the next picture tries again */ }
}

const attachment = createCodexClipboardImageAttachment<Buffer>({
    now: () => Date.now(),
    relativePath: (first, second, filename) => posix.join(first, second, filename()),
    imagePath: (projectPath, relativeImagePath) => join(projectPath, relativeImagePath),
    defaultReader: () => readClipboardImagePng,
    // The project can hold links that lead out of it. Nothing is written through one.
    ensureDirectory: (projectPath, first, second) => {
        const folder = posix.join(first, second);
        makeFolders(projectPath, folder);
        keepPrivate(projectPath, folder);
    },
    writeImage: (hostImagePath, image) => {
        const second = dirname(hostImagePath), first = dirname(second);
        replaceBelow(dirname(first), posix.join(basename(first), basename(second), basename(hostImagePath)), image);
    },
});

export const buildCodexClipboardImageRelativePath: (timestamp: number) => string = attachment.buildCodexClipboardImageRelativePath;
export const maybeAttachCodexClipboardImage: (
    projectPath: string,
    args: string[],
    options: {
        enabled: boolean;
        clipboardUrl?: string;
        clipboardToken?: string;
        timestamp?: number;
        readImage?: (clipboardUrl: string, clipboardToken: string) => Promise<Buffer | null>;
    },
) => Promise<ClipboardImageAttachmentResult> = async (projectPath, args, options) => {
    try { return await attachment.maybeAttachCodexClipboardImage(projectPath, args, options); }
    catch (error) {
        // Codex starts all the same, as it does without an image.
        console.error(`The clipboard image was not attached. ${error instanceof Error ? error.message : String(error)}. Correct this, then start Codex again to attach it.`);
        return { args: [...args] };
    }
};
