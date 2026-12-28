import { isCodexSubcommand, isCodexValueOption } from "../tool-registry.js";

export const CODEX_CLIPBOARD_IMAGE_PROMPT = "Please inspect the attached clipboard image.";

export interface ClipboardImageAttachmentResult {
    args: string[];
    relativeImagePath?: string;
}

function hasInlineValueOption(arg: string, option: string): boolean {
    return arg.startsWith(`${option}=`);
}

export const CODEX_CLIPBOARD_IMAGE_DIRECTORIES = [".omx", "clipboard-images"] as const;

export function codexClipboardImageFilename(timestamp: number): string {
    return `clipboard-${timestamp}.png`;
}

export function injectCodexClipboardImageArgs(args: string[], imagePath: string): string[] {
    if (args.length === 0) {
        return args;
    }

    for (let i = 1; i < args.length && args[i] !== "--"; i++) {
        const arg = args[i];
        if (arg === "-i" || arg === "--image" || hasInlineValueOption(arg, "--image")) {
            return [...args];
        }
    }

    // Codex reads every word after a separate --image as one more picture, and no option after --.
    const image = `--image=${imagePath}`;
    for (let i = 1; i < args.length; i++) {
        const arg = args[i];
        if (arg === "--") {
            return [...args.slice(0, i), image, ...args.slice(i), ...(i + 1 < args.length ? [] : [CODEX_CLIPBOARD_IMAGE_PROMPT])];
        }
        if (isCodexValueOption(arg)) {
            i += 1;
            continue;
        }
        if (arg.includes("=") && isCodexValueOption(arg.split("=", 1)[0])) {
            continue;
        }
        if (arg.startsWith("-")) {
            continue;
        }
        return isCodexSubcommand(arg) ? [...args] : [...args.slice(0, i), image, ...args.slice(i)];
    }
    return [...args, image, CODEX_CLIPBOARD_IMAGE_PROMPT];
}

export type CodexClipboardImageReader<Image> = (clipboardUrl: string, clipboardToken: string) => Promise<Image | null>;

export interface CodexClipboardImageAttachmentOptions<Image> {
    enabled: boolean;
    clipboardUrl?: string;
    clipboardToken?: string;
    timestamp?: number;
    readImage?: CodexClipboardImageReader<Image>;
}
