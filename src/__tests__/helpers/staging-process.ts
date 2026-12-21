import { stageLogin, type StagedLogin } from "../../credentials/adapters/mac-login.js";
import type { LoginHost } from "../../credentials/adapters/login.js";
import { folderContainer } from "./login-container.js";

// Stands for the `ccc` process of one session. It runs until it is killed.
const {request,host,root} = JSON.parse(process.argv[2]) as {request: StagedLogin; host: LoginHost; root: string};
const container = folderContainer(root);
const staged = await stageLogin(request,"container",container.runner,host);
console.log(container.path(staged.environment[0][1]));
setInterval(() => {},1000);
