import { z } from "zod";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { listFolder, readText, writeText } from "../adapters/checkout-files.js";

const place = {project:z.uuid(),checkout:z.uuid().optional()};
const path = z.string().min(1).max(4096);
const revision = z.string().regex(/^[a-f0-9]{64}$/);

/** Light browsing and editing. Every request names a project and one of its folders. The registry decides
 *  where that is, so a path of the page never reaches a file of another project. */
export const createFileFeature: FeatureFactory = ({projects}) => {
    const root = (at: {project: string; checkout?: string}) => projects.resolve(at.project,at.checkout).checkout.path;
    return {actions:{
        fileList:reading(z.strictObject({...place,folder:z.string().max(4096)}),input => listFolder(root(input),input.folder)),
        fileRead:reading(z.strictObject({...place,path,known:revision.optional()}),input => readText(root(input),input.path,input.known)),
        /** `revision`: null creates a file that must not exist, with the permissions `mode`. */
        fileWrite:action(z.strictObject({...place,path:typed(path,"파일 이름을 입력하세요."),text:z.string(),revision:revision.nullable(),mode:z.int().min(0).max(0o777).optional()}),
            input => writeText(root(input),input.path,input.text,input.revision,input.mode)),
    }};
};
