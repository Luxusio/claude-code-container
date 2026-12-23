import { readLogin, type HeldTool, type LoginHost } from "../../credentials/adapters/login.js";

// One session process that needs a login. Prints the outcome without the credential.
const {tool,identity,sources,host,at} = JSON.parse(process.argv[2]) as {tool: HeldTool; identity: string; sources: string[]; host: LoginHost; at: number};
await new Promise(done => setTimeout(done,at - Date.now()));
const result = await readLogin(tool,identity,sources,host);
console.log(JSON.stringify(result.state === "ready" ? {state:"ready",expiresAt:result.login.expiresAt,leaked:result.login.payload.includes("refresh-")} : result));
