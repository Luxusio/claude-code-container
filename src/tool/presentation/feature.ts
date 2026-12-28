import { isAbsolute } from "node:path";
import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { choose, localTools, npmBy } from "../adapters/local.js";
import { tools } from "../domain/index.js";

/** Copied as a path in Windows it stands in quotes. */
const inQuotes = (file: string) => file.replace(/^"(.*)"$/,"$1");

/** Shows the AI tools of this computer, and lets the user name the file of one. */
export const createToolFeature: FeatureFactory = ({events}) => {
    async function list() {
        const {all,changed} = await localTools.all();
        if (changed) events.publish({type:"tools.changed"});
        return all;
    }
    return {actions:{
        toolList:reading(z.strictObject({}),async () => ({tools:await list()})),
        /** Whether a tool that its maker offers as an npm package can be installed. */
        toolNpm:reading(z.strictObject({}),async () => ({npm:await npmBy()})),
        toolChoose:action(z.strictObject({tool:z.enum(tools),file:typed(z.string().trim().min(1).max(4096).transform(inQuotes).refine(isAbsolute),"Enter the full path of the program.").nullable()}),async ({tool,file}) => {
            if (file !== null) {
                const result = await localTools.try(file);
                if (!("found" in result)) {
                    if (result.why === undefined) throw new ServerError("tool-file-missing","There is no file here.",{file});
                    throw new ServerError("tool-file-broken",result.why,{file,why:result.why});
                }
            }
            choose(tool,file ?? undefined);
            const now = await list();
            events.publish({type:"tools.changed"});
            return {tools:now};
        }),
    }};
};
