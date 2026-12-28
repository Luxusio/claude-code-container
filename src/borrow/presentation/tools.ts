import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { createClean } from "../application/clean.js";
import type { Answer, createLoans } from "../application/loans.js";
import { actions, wrongIn } from "../domain/index.js";
import type { Holder } from "../ports/index.js";

const line = (max: number) => z.string().trim().min(1).max(max);
const reason = line(300).describe("What you need it for, in one sentence, in the language of the user. They read it on the card.");
const said = ({picture,pictureType = "image/jpeg",...answer}: Answer) => ({content:[{type:"text" as const,text:JSON.stringify(answer)},...(picture ? [{type:"image" as const,data:picture.toString("base64"),mimeType:pictureType}] : [])]});

const refused = (why: string): Answer => ({state:"refused",why});

export interface Lending { loans: ReturnType<typeof createLoans>; phones: ReturnType<typeof createLoans>; clean: ReturnType<typeof createClean>; holder(): Promise<Holder | undefined>;
    /** Hands `use` a copy of a file of the project that only CCC can change. */
    file(path: string, use: (copy: string) => Promise<Answer>): Promise<Answer> }
/** Devices, as an agent gets them. CCC asks the user itself where that is needed, so the CLI does not ask before. */
export function registerBorrowTools(server: McpServer, {loans,phones,clean,holder,file}: Lending, session: string) {
    /** Of the user, with their accounts. */
    const theirs = () => phones.has(session) ? phones : loans;
    server.registerTool("device_borrow",{
        description:"Get a device to test on. One at a time.\n"
            + "android: a new Android on the user's computer that is thrown away afterwards. Do with it what you want, nobody is asked.\n"
            + "browser: the user's own signed-in browser, only for what needs their account. Needs address and reason. The user decides on a card about every site, every further address that you open, and every tap. "
            + "For other pages use your own browser. Call it again to open another page.\n"
            + "phone: the user's own phone, only for what a new Android cannot show. Needs address and reason. With address \"test\" you install your app there with borrowed_install, and nobody is asked inside of it. "
            + "With the name of an app, such as com.example.shop, you see that one, and the user decides on every tap.\n"
            + "Give it back with borrowed_return as soon as you are done.",
        inputSchema:{device:z.enum(["android","browser","phone"]),address:line(4000).optional(),reason:reason.optional(),browser:line(200).optional().describe("The name of the browser or phone, if there are several.")},
    },async ({device,address,reason,browser},{signal}) => {
        const own = await holder();
        if (!own) return said(refused("CCC does not know this session."));
        const has = clean.has(session) ? "android" : loans.has(session) ? "browser" : phones.has(session) ? "phone" : undefined;
        if (has && has !== device) return said(refused("You have the device \"" + has + "\". Give it back first with borrowed_return."));
        if (device === "android") return said(await clean.borrow(own,signal));
        return said(address && reason ? await (device === "phone" ? phones : loans).borrow(own,{address,reason,browser},signal) : refused("This device needs address and reason."));
    });
    server.registerTool("borrowed_see",{
        description:"What the borrowed device shows: a picture, and the text with a ref for every place. Asks nobody.",
        inputSchema:{tab:z.int().min(0).max(99).optional().describe("Browser: turns to this one of the listed tabs first.")},
    },async ({tab}) => said(clean.has(session) ? await clean.see(session) : await theirs().see(session,tab)));
    server.registerTool("borrowed_act",{
        description:"Do something on the borrowed device. In the user's browser and in other apps of their phone they see every step on a card and decide, except when you only scroll, and what they agreed to cannot be undone. Put steps that belong together into one call. "
            + "All refs are those of the last look, so stop where the screen changes, look, and go on.",
        inputSchema:{reason,steps:z.array(z.strictObject({do:z.enum(actions),ref:line(40).optional().describe("For tap, type and choose. Android also takes \"x,y\" in the picture."),
            text:z.string().max(10_000).optional().describe("type: replaces what is in the field. key: such as Enter or Control+A, on Android enter, home or delete. choose: the option. scroll: up or down. answer: yes or no, to a question of the page.")})).min(1).max(20)},
    },async ({steps,reason},{signal}) => {
        if (!clean.has(session)) return said(await theirs().act(session,steps,reason,signal));
        const wrong = wrongIn(steps);
        return said(wrong ? refused(wrong) : await clean.act(session,steps));
    });
    server.registerTool("borrowed_log",{description:"What went wrong on the borrowed device. Browser: the console and requests that failed. Android: crashes and the log of the app that you installed.",inputSchema:{}},
        async () => said(clean.has(session) ? await clean.log(session) : await theirs().log(session)));
    server.registerTool("borrowed_install",{description:"Android: install an app from an .apk file of the project, and start it. One that you installed before is replaced.",inputSchema:{path:line(1000)}},
        async ({path}) => said(clean.has(session) || phones.has(session) ? await file(path,copy => (clean.has(session) ? clean : phones).install(session,copy)) : refused("You have no Android. Get one with device_borrow.")));
    server.registerTool("borrowed_run",{description:"Only a new Android, not a phone: run a command in the shell of the device, such as `am`, `pm`, `settings` or `logcat -d`.",inputSchema:{command:line(4000)}},
        async ({command}) => said(clean.has(session) ? await clean.run(session,command) : refused(phones.has(session) ? "The phone of the user has no shell for you. borrowed_log has the log of your app." : "You have no Android. Get one with device_borrow.")));
    server.registerTool("borrowed_return",{description:"Give the borrowed device back. A new Android is thrown away. On a phone your app stays for the next time.",inputSchema:{}},
        async () => said(clean.has(session) ? await clean.giveBack(session) : await theirs().giveBack(session)));
}
