import { z } from "zod";
import { fitted } from "../../automation/domain/index.js";
import { typed } from "../../server/presentation/feature.js";
import { branch, branchRule, connectionInput, limit, mappingOf, watchInput } from "../adapters/store.js";

const id = {id:z.uuid()}, key = typed(z.string().min(1).max(500),"이슈 번호를 입력하세요."),
    query = typed(z.string().max(4000),"검색 조건은 4,000자까지 쓸 수 있습니다.");
const title = typed(z.string().trim().min(1).max(255),"제목은 1자부터 255자까지 쓸 수 있습니다."), body = typed(z.string().max(20000),"설명은 20,000자까지 쓸 수 있습니다.");
const mapping = mappingOf(typed);
export const none = z.strictObject({});
export const connectionSave = z.strictObject({id:z.uuid().optional(),...connectionInput,name:typed(connectionInput.name,"연결 이름을 확인하세요."),
    baseUrl:typed(connectionInput.baseUrl.max(500),"서비스 주소를 500자 안으로 입력하세요.").default(""),
    email:typed(z.string().trim().max(200),"계정 이메일은 200자까지 쓸 수 있습니다.").optional()});
export const byId = z.strictObject(id);
/** Without a token the stored one is deleted. `baseUrl` and `place`: the service the token is meant for. Printable ASCII only: it becomes a header. */
export const tokenSet = z.strictObject({...id,
    token:typed(z.string().trim().regex(/^[\x21-\x7e]{1,4000}$/),"토큰은 공백 없는 영문, 숫자, 기호로 4,000자까지 쓸 수 있습니다.").optional(),
    baseUrl:z.string().max(8000).optional(),place:z.string().max(100000).optional(),
    /** Secrets of a plugin by the name of the setting. Those that are left out stay as they are. */ secrets:z.record(z.string().max(100),typed(z.string().min(1).max(8000),"비밀값은 1자부터 8,000자까지 쓸 수 있습니다.")).optional()});
export const watchSave = z.strictObject({id:z.uuid().optional(),...watchInput,query});
export const mappingSave = z.strictObject({mapping,revision:z.int().nonnegative()});
export const limitSave = z.strictObject({limit});
const sample = z.array(typed(z.string().max(200),"미리보기의 값은 하나에 200자까지 쓸 수 있습니다.")).max(100);
export const preview = z.strictObject({mapping,samples:z.array(z.strictObject({solution:sample,cycle:sample})).max(50).optional(),
    issues:z.strictObject({connection:z.uuid(),query}).optional()});
export const search = z.strictObject({connection:z.uuid(),query});
export const start = z.strictObject({connection:z.uuid(),key,/** Answer to a record that waits because of `copy`. */ copy:z.enum(["keep","new"]).optional()});
export const byRecord = byId;
export const repositories = z.strictObject({project:z.uuid()});
export const mergeCreate = z.strictObject({...id,connection:z.uuid(),repository:z.string().min(1).max(500),checkout:z.string().min(1).max(200),source:branch,target:typed(branch,branchRule),title,body,requestId:z.uuid()});

const name = z.string().max(200).optional();
export const triggerInput = z.looseObject({connection:name,query,everySeconds:z.coerce.number().int().min(30).max(86400).default(300)});
export const createdInput = z.looseObject({connection:name,place:z.string().max(500).default(""),query:query.default(""),everySeconds:z.coerce.number().int().min(30).max(86400).default(300)});
/** What a step writes contains texts of others, such as the title of an issue and the answer of an agent. Too long is no reason to fail. */
const stepTitle = z.string().trim().min(1).transform(t => t.length > 255 ? t.slice(0,254).replace(/[\ud800-\udbff]$/,"") + "…" : t),
    stepText = z.string().trim().transform(t => fitted(t,20000));
const people = z.array(z.string().trim().min(1).max(200)).max(20).optional();
export const statusInput = z.strictObject({issue:key,connection:name,status:z.string().trim().min(1).max(100)});
export const assignInput = z.strictObject({issue:key,connection:name,person:z.string().trim().max(200).optional()});
export const readInput = z.strictObject({issue:key,connection:name});
export const commentInput = z.strictObject({issue:key,connection:name,text:stepText.refine(t => t.length > 0)});
export const roomInput = z.strictObject({most:z.int().min(1).max(100)});
export const stepInput = z.looseObject({issue:key,connection:name});
export const issueMergeInput = z.strictObject({connection:name,issue:key,title:stepTitle.optional(),body:stepText.default(""),reviewers:people});
export const mergeInput = z.strictObject({connection:name,repository:z.string().min(1).max(500).optional(),source:branch.optional(),checkout:z.uuid().optional(),target:branch,title:stepTitle,body:stepText.default(""),reviewers:people})
    .refine(i => i.checkout !== undefined || i.repository !== undefined && i.source !== undefined,"작업 폴더, 또는 저장소와 작업 브랜치가 필요합니다.");
