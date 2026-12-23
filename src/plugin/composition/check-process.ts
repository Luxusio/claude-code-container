import { checkPlugin } from "./check.js";

// Entry behind `check.mjs` of the kit for authors.
const [folder] = process.argv.slice(2);
if (!folder) console.log("사용법: node check.mjs <플러그인 폴더>");
process.exitCode = folder && await checkPlugin(folder,line => { console.log(line); }) ? 0 : 1;
