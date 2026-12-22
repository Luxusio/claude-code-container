import { z } from "zod";
import { typed } from "../../server/presentation/feature.js";
import { branch, connectionInput, limit, mapping, watchInput } from "../adapters/store.js";

const id = {id:z.uuid()}, record = {id:z.string().min(1).max(1000)}, key = typed(z.string().min(1).max(500),"이슈 번호를 입력하세요."),
    query = typed(z.string().max(4000),"검색 조건은 4,000자까지 쓸 수 있습니다.");
const title = typed(z.string().trim().min(1).max(255),"제목은 1자부터 255자까지 쓸 수 있습니다."), body = typed(z.string().max(20000),"설명은 20,000자까지 쓸 수 있습니다.");
export const none = z.strictObject({});
export const connectionSave = z.strictObject({id:z.uuid().optional(),...connectionInput,name:typed(connectionInput.name,"연결 이름을 확인하세요."),
    baseUrl:typed(connectionInput.baseUrl.max(500),"서비스 주소를 500자 안으로 입력하세요.").default("")});
export const byId = z.strictObject(id);
/** Without a token the stored one is deleted. `baseUrl` and `place`: the service the token is meant for. Printable ASCII only: it becomes a header. */
export const tokenSet = z.strictObject({...id,
    token:typed(z.string().trim().regex(/^[\x21-\x7e]{1,4000}$/),"토큰은 공백 없는 영문, 숫자, 기호로 4,000자까지 쓸 수 있습니다.").optional(),
    baseUrl:z.string().max(8000).optional(),place:z.string().max(100000).optional(),
    /** Secrets of an extension by the name of the setting. Those that are left out stay as they are. */ secrets:z.record(z.string().max(100),z.string().min(1).max(8000)).optional()});
export const watchSave = z.strictObject({id:z.uuid().optional(),...watchInput,query});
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
