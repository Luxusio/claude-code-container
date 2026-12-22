import { z } from "zod";
import { branch, connectionInput, limit, mapping, watchInput } from "../adapters/store.js";

const id = {id:z.uuid()}, record = {id:z.string().min(1).max(1000)}, key = z.string().min(1).max(500), query = z.string().max(4000);
const title = z.string().trim().min(1).max(255), body = z.string().max(20000);
export const none = z.strictObject({});
export const connectionSave = z.strictObject({id:z.uuid().optional(),...connectionInput,baseUrl:connectionInput.baseUrl.max(500).default("")});
export const byId = z.strictObject(id);
/** Without a token the stored one is deleted. `baseUrl` and `place`: the service the token is meant for. Printable ASCII only: it becomes a header. */
export const tokenSet = z.strictObject({...id,token:z.string().trim().regex(/^[\x21-\x7e]{1,4000}$/).optional(),
    baseUrl:z.string().max(8000).optional(),place:z.string().max(100000).optional(),
    /** Secrets of an extension by the name of the setting. Those that are left out stay as they are. */ secrets:z.record(z.string().max(100),z.string().min(1).max(8000)).optional()});
export const watchSave = z.strictObject({id:z.uuid().optional(),...watchInput});
export const mappingSave = z.strictObject({mapping,revision:z.int().nonnegative()});
export const limitSave = z.strictObject({limit});
export const preview = z.strictObject({mapping,samples:z.array(z.strictObject({solution:z.array(z.string().max(200)).max(20),cycle:z.array(z.string().max(200)).max(20)})).max(50).optional(),
    issues:z.strictObject({connection:z.uuid(),query}).optional()});
export const search = z.strictObject({connection:z.uuid(),query});
export const start = z.strictObject({connection:z.uuid(),key,/** Answer to a record that waits because of `copy`. */ copy:z.enum(["keep","new"]).optional()});
export const byRecord = z.strictObject(record);
export const repositories = z.strictObject({project:z.uuid()});
export const mergeCreate = z.strictObject({...record,connection:z.uuid(),repository:z.string().min(1).max(500),checkout:z.string().min(1).max(200),source:branch,target:branch,title,body,requestId:z.uuid()});

const name = z.string().max(200).optional();
export const triggerInput = z.looseObject({connection:name,query,everySeconds:z.coerce.number().int().min(30).max(86400).default(300)});
export const stepInput = z.looseObject({issue:key,connection:name});
export const issueMergeInput = z.strictObject({connection:name,issue:key,title:title.optional(),body:body.default("")});
export const mergeInput = z.strictObject({connection:name,repository:z.string().min(1).max(500),source:branch,target:branch,title,body:body.default("")});
