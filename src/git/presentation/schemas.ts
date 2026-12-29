import { z } from "zod";
import { composed } from "../../repository/adapters/places.js";
import { typed } from "../../server/presentation/feature.js";
import { chosenLimit } from "../domain/limits.js";
import type { Request } from "../domain/model.js";

const checkout = {project:z.uuid(),checkout:z.uuid().optional()};
const sha = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);
const row = z.string().regex(/^[0-9a-f]{24}$/);
const ref = z.string().regex(/^refs\/(heads|remotes)\/[^\0-\x20\x7f~^:?*[\\]+$/).max(500);
const point = z.union([sha,ref]);
const name = typed(z.string().min(1).max(250),"이름은 1자부터 250자까지 쓸 수 있습니다.");
// The name that Git will answer with, for every later comparison.
const branch = name.transform(composed);
const files = z.array(row).min(1).max(chosenLimit);
// A path inside a commit. It is only compared with entries of that commit.
const path = z.string().min(1).max(4096).refine(p => !p.includes("\0"));
const flag = z.boolean().optional();

const request: z.ZodType<Request> = z.discriminatedUnion("kind",[
    z.strictObject({kind:z.enum(["stage","unstage"]),files}),
    z.strictObject({kind:z.enum(["stage-lines","unstage-lines"]),file:row,lines:z.array(z.int().min(0).max(40000)).min(1).max(20000)}),
    z.strictObject({kind:z.literal("commit"),message:typed(z.string().trim().min(1).max(60000).refine(m => !m.includes("\0")),"커밋 메시지를 60,000자 안으로 입력하세요."),
        amend:flag,rewrite:flag}),
    z.strictObject({kind:z.literal("fetch"),remote:name,branch:branch.optional()}),
    z.strictObject({kind:z.literal("push"),remote:name,target:branch,upstream:flag,rewrite:flag}),
    z.strictObject({kind:z.literal("branch-create"),name:branch,from:sha,track:ref.optional(),follow:ref.optional(),
        restore:z.strictObject({remote:z.string().max(2000).regex(/^[^-\0-\x1f\x7f][^\0-\x1f\x7f]*$/),merge:z.string().max(500).regex(/^refs\/[^\0-\x20\x7f~^:?*[\\]+$/)}).optional(),switch:flag,loose:flag}),
    z.strictObject({kind:z.literal("branch-rename"),branch:ref,name:branch}),
    z.strictObject({kind:z.literal("branch-delete"),branch:ref,unmerged:flag}),
    z.strictObject({kind:z.literal("switch"),branch:ref,loose:flag}),
    z.strictObject({kind:z.literal("merge"),source:point,mode:z.enum(["ff","no-ff","ff-only"])}),
    z.strictObject({kind:z.literal("rebase"),onto:point,published:flag}),
    z.strictObject({kind:z.enum(["cherry-pick","revert"]),commit:sha}),
    z.strictObject({kind:z.literal("uncommit"),commit:sha,published:flag}),
    z.strictObject({kind:z.literal("tag-create"),name:branch,from:sha}),
    z.strictObject({kind:z.enum(["continue","skip","abort"]),hidden:flag}),
    z.strictObject({kind:z.literal("resolve"),file:row,choice:z.enum(["ours","theirs","file","content","delete"]),content:z.string().max(100000).optional(),markers:flag}),
    z.strictObject({kind:z.literal("worktree-add"),from:sha,branch:branch.optional(),detach:flag}),
    z.strictObject({kind:z.literal("worktree-remove"),worktree:row,ignored:flag,missing:flag}),
    z.strictObject({kind:z.literal("worktree-lock"),worktree:row,locked:z.boolean()}),
    z.strictObject({kind:z.literal("worktree-connect"),worktree:row}),
    z.strictObject({kind:z.literal("stash"),message:typed(z.string().max(500).refine(m => !/[\0\n\r]/.test(m)),"메모는 한 줄로 500자까지 쓸 수 있습니다."),
        untracked:z.boolean(),files:files.optional()}),
    z.strictObject({kind:z.literal("stash-apply"),stash:sha,drop:flag}),
    z.strictObject({kind:z.literal("stash-drop"),stash:sha}),
]);
const whitespace = flag;
/** Git leaves out these characters, and a dash at the beginning would make it an option. */
const person = z.string().trim().min(1).max(200).refine(value => !/[<>\0-\x1f\x7f]/.test(value) && !value.startsWith("-"));
export const schemas = {
    gitRepositories:z.strictObject({project:z.uuid()}),
    gitStatus:z.strictObject({...checkout,known:row.optional(),heard:flag}),
    gitDiff:z.strictObject({...checkout,id:z.string().max(100),whitespace}),
    gitGraph:z.strictObject({...checkout,graph:row.optional(),scope:z.enum(["all","head"]).optional(),from:z.int().min(0).max(1000000),count:z.int().min(1).max(400),locate:sha.optional()}),
    gitSearch:z.strictObject({...checkout,words:typed(z.string().trim().min(2).max(200).refine(w => !/[\0\n]/.test(w)),"검색어는 한 줄로 2자부터 200자까지 쓸 수 있습니다.")}),
    gitCommitDetail:z.strictObject({...checkout,commit:sha,parent:sha.optional()}),
    gitCompare:z.strictObject({...checkout,from:sha,to:sha}),
    gitCommitDiff:z.strictObject({...checkout,from:sha.optional(),to:sha,path,earlier:path.optional(),whitespace}),
    gitReferences:z.strictObject(checkout),
    gitReflog:z.strictObject({...checkout,ref:ref.optional()}),
    gitLost:z.strictObject(checkout),
    gitAuthor:z.strictObject({...checkout,name:typed(person,"이름을 적으세요. < > 기호와 줄바꿈은 쓸 수 없습니다."),
        email:typed(person.refine(value => /^[^\s@]+@[^\s@]+$/.test(value)),"이메일 주소를 확인하세요. 예: name@example.com")}),
    gitInit:z.strictObject({...checkout,inside:z.boolean().optional()}),
    /** `request`: the user read this in the preview of it. */
    gitTrust:z.strictObject({...checkout,id:row,request:request.optional()}),
    gitKeptForget:z.strictObject({...checkout,id:z.string().max(100)}),
    gitCancel:z.strictObject({...checkout,requestId:z.uuid()}),
    gitConflict:z.strictObject({...checkout,id:row}),
    gitPreview:z.strictObject({...checkout,request,/** For `gitCancel`. */ requestId:z.uuid().optional(),/** `gitRun` follows at once if nothing is in the way. */ direct:z.boolean().optional()}),
    gitRun:z.strictObject({...checkout,requestId:z.uuid(),request,seen:z.record(z.string().max(100),z.string().max(4200))}),
    gitPointAdd:z.strictObject({project:z.uuid(),session:z.uuid(),requestId:z.uuid(),note:typed(z.string().trim().max(500),"메모는 500자까지 쓸 수 있습니다.")}),
    gitPointList:z.strictObject({project:z.uuid(),session:z.uuid().optional()}),
    gitPointRemove:z.strictObject({project:z.uuid(),id:z.uuid()}),
};
