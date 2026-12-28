import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Answer, createLoans } from "../application/loans.js";
import { actions } from "../domain/index.js";
import type { Holder } from "../ports/index.js";

const line = (max: number) => z.string().trim().min(1).max(max);
const reason = line(300).describe("What you need it for, in one sentence, in the language of the user. They read it on the card.");
const said = ({picture,...answer}: Answer) => ({content:[{type:"text" as const,text:JSON.stringify(answer)},...(picture ? [{type:"image" as const,data:picture.toString("base64"),mimeType:"image/jpeg"}] : [])]});

/** The browser of the user, as an agent gets it. CCC asks the user itself, so the CLI does not ask before. */
export function registerBorrowTools(server: McpServer, loans: ReturnType<typeof createLoans>, holder: () => Promise<Holder | undefined>, session: string) {
    server.registerTool("device_borrow",{
        description:"Borrow the user's own signed-in browser and open a page in it. Only for what needs the user's account. For everything else use your own browser, where you may do anything. "
            + "The user decides on a card, once per site. Call it again to open another page. Give it back with borrowed_return as soon as you are done.",
        inputSchema:{address:line(4000),reason,browser:line(200).optional().describe("Its name, if there are several.")},
    },async (wish,{signal}) => {
        const own = await holder();
        return said(own ? await loans.borrow(own,wish,signal) : {state:"refused",why:"CCC does not know this session."});
    });
    server.registerTool("borrowed_see",{
        description:"What the borrowed browser shows: a picture, and the text with a ref for every place. Asks nobody.",
        inputSchema:{tab:z.int().min(0).max(99).optional().describe("Turns to this one of the listed tabs first.")},
    },async ({tab}) => said(await loans.see(session,tab)));
    server.registerTool("borrowed_act",{
        description:"Do something in the borrowed browser. The user sees every step on a card and decides, except when you only scroll. Put steps that belong together into one call. "
            + "All refs are those of the last borrowed_see, so stop where the page changes, look, and go on. What the user agreed to cannot be undone.",
        inputSchema:{reason,steps:z.array(z.strictObject({do:z.enum(actions),ref:line(40).optional().describe("For tap, type and choose."),
            text:z.string().max(10_000).optional().describe("type: replaces what is in the field. key: such as Enter or Control+A. choose: the option. scroll: up or down. answer: yes or no, to a question of the page.")})).min(1).max(20)},
    },async ({steps,reason},{signal}) => said(await loans.act(session,steps,reason,signal)));
    server.registerTool("borrowed_log",{description:"What the pages of the borrowed browser wrote to the console, and requests that failed.",inputSchema:{}},() => said(loans.log(session)));
    server.registerTool("borrowed_return",{description:"Give the borrowed browser back. The user stays signed in.",inputSchema:{}},async () => said(await loans.giveBack(session)));
}
