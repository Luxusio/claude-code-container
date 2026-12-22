import { checkExtension } from "./check.js";

// Entry behind `check.mjs` of the kit for authors.
const [folder] = process.argv.slice(2);
if (!folder) console.log("사용법: node check.mjs <Extension 폴더>");
process.exitCode = folder && await checkExtension(folder,line => { console.log(line); }) ? 0 : 1;
