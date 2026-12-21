import { build } from "esbuild-wasm";
import { gzipSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// Stable filenames keep the local HTTP allowlist independent of the build.
for (const name of ["workbench", "editor", "terminal", "git"]) {
    const result = await build({
        entryPoints: ["web/" + name + ".ts"], outdir: "dist/web",
        platform: "browser", format: "esm", target: "es2022", minify: true,
        bundle: true, legalComments: "inline", write: false,
    });
    mkdirSync(resolve("dist/web"), {recursive:true});
    for (const file of result.outputFiles) {
        writeFileSync(file.path, file.contents);
        writeFileSync(file.path + ".gz", gzipSync(file.contents));
    }
}
