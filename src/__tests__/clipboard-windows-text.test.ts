import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { buildWindowsClipboardReadCommand, parseWindowsClipboardSnapshot } from "../clipboard-server.js";

/** Reads a stand-in, so that the test never touches the clipboard of the user. */
function read(text: string) {
    const clip = `Add-Type -TypeDefinition 'public static class FakeClipboard { public static string Text; public static object GetDataObject() { return null; }
        public static object GetImage() { return null; } public static bool ContainsFileDropList() { return false; } public static string GetText() { return Text; } }'`;
    const script = [clip,`[FakeClipboard]::Text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text).toString("base64")}'))`,
        "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
        buildWindowsClipboardReadCommand().replaceAll("[System.Windows.Forms.Clipboard]","[FakeClipboard]")].join("\n");
    const {stdout} = spawnSync("powershell.exe",["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(script,"utf16le").toString("base64")],{encoding:"utf8",windowsHide:true});
    return parseWindowsClipboardSnapshot(stdout.trim())?.text?.toString("utf8");
}

it.runIf(process.platform === "win32").each([["one line","hello"],["several lines","PS C:\\> ccc\r\nerror: \"c\" <not found> | 한글"],["a path in quotes","\"C:\\none\\a.png\""],["only quotes","say \"x\" > y"]])(
    "reads copied text whatever it holds: %s",(_name, text) => { expect(read(text)).toBe(text); },60_000);
