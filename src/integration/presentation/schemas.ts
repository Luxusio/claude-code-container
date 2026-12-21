import { z } from "zod";
import { branch, connectionInput, limit, mapping, watchInput } from "../adapters/store.js";

const id = {id:z.uuid()}, record = {id:z.string().min(1).max(1000)}, key = z.string().min(1).max(500), query = z.string().max(4000);
const title = z.string().trim().min(1).max(255), body = z.string().max(20000);
export const none = z.strictObject({});
export const connectionSave = z.strictObject({id:z.uuid().optional(),...connectionInput});
export const byId = z.strictObject(id);
/** Without a token the stored one is deleted. Printable ASCII only: it becomes a header. */
export const tokenSet = z.strictObject({...id,token:z.string().trim().regex(/^[\x21-\x7e]{1,4000}$/).optional()});
export const watchSave = z.strictObject({id:z.uuid().optional(),...watchInput});
export const mappingSave = z.strictObject({mapping,revision:z.int().nonnegative()});
export const limitSave = z.strictObject({limit});
export const preview = z.strictObject({mapping,samples:z.array(z.strictObject({solution:z.array(z.string().max(200)).max(20),cycle:z.array(z.string().max(200)).max(20)})).max(50).optional(),
    issues:z.strictObject({connection:z.uuid(),query}).optional()});
export const search = z.strictObject({connection:z.uuid(),query});
export const start = z.strictObject({connection:z.uuid(),key});
export const byRecord = z.strictObject(record);
export const repositories = z.strictObject({project:z.uuid()});
export const mergeCreate = z.strictObject({...record,checkout:z.string().min(1).max(200),source:branch,target:branch,title,body,requestId:z.uuid()});

const name = z.string().max(200).optional();
export const triggerInput = z.looseObject({connection:name,query,everySeconds:z.coerce.number().int().min(30).max(86400).default(300)});
export const stepInput = z.looseObject({issue:key,connection:name});
export const mergeInput = z.strictObject({connection:name,repository:z.string().min(1).max(500),source:branch,target:branch,title,body:body.default("")});
