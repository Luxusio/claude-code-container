/** The bytes of a .vbs file. Without the byte order mark, wscript reads the file in the code page of the computer and breaks other letters. */
export function windowsScriptBytes(script: string): Buffer {
    return Buffer.from(`\ufeff${script}`, "utf16le");
}
