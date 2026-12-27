import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NotShown } from "../adapters/shown.js";
import type { ShownFiles } from "../application/shown.js";
import { shownLimits } from "../domain/shown.js";

const line = (max: number) => z.string().trim().min(1).max(max);
export function registerFileTools(server: McpServer, shown: ShownFiles, project: string, session: string) {
    const answer = (data: unknown) => ({content:[{type:"text" as const,text:JSON.stringify(data)}]});
    server.registerTool("file_show",{
        description:"Show the user pictures or other files in this conversation, for example screenshots of what you changed, a video, a document. CCC copies them, so show what is finished. The user sees pictures at once, can open every file, and can comment on places in a picture. "
            + "Use it whenever the user would want to see something instead of reading about it. No secrets.",
        inputSchema:{files:z.array(line(1000)).min(1).max(shownLimits.files).describe("Paths in your working folder or among your temporary files, or of files that this conversation or a thread was given. Several pictures stand beside each other."),
            caption:line(shownLimits.caption).optional().describe("What they show, in one sentence, in the language of the user."),
            request_id:z.uuid().optional().describe("Use the same UUID when repeating a request whose answer was lost.")},
    },async ({files,caption,request_id}) => {
        try { return answer({state:"shown",files:(await shown.show(project,session,files,caption,request_id)).files.map(f => f.name)}); }
        catch (error) {
            if (!(error instanceof NotShown)) throw error;
            return {...answer({state:"not shown",why:error.message + ". Nothing was shown."}),isError:true};
        }
    });
}
