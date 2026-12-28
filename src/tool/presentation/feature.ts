import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { choose, localTools } from "../adapters/local.js";
import { tools } from "../domain/index.js";

/** Shows the AI tools of this computer, and lets the user name the file of one. */
export const createToolFeature: FeatureFactory = ({events}) => {
    async function list() {
        const {all,changed} = await localTools.all();
        if (changed) events.publish({type:"tools.changed"});
        return all;
    }
    return {actions:{
        toolList:reading(z.strictObject({}),async () => ({tools:await list()})),
        toolChoose:action(z.strictObject({tool:z.enum(tools),file:typed(z.string().trim().min(1).max(4096),"Enter the full path of the program.").nullable()}),async ({tool,file}) => {
            // Copied as a path in Windows it stands in quotes.
            const named = file?.replace(/^"(.*)"$/,"$1");
            if (named !== undefined) {
                const result = await localTools.try(named);
                if (!("found" in result)) throw new ServerError(result.why === undefined ? "tool-file-missing" : "tool-file-broken",result.why ?? "There is no file here.",{file:named,...(result.why === undefined ? {} : {why:result.why})});
            }
            choose(tool,named);
            const now = await list();
            events.publish({type:"tools.changed"});
            return {tools:now};
        }),
    }};
};
