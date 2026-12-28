import type { Socket } from "node:net";
import { z } from "zod";
import { provided, settingTypes, type Described, type Provided, type SettingDefinition } from "../domain/index.js";
import type { Stored } from "../ports/index.js";

/** Limits of single values. The process of the plugin checks them first, so that a mistake does not end it. */
export const nameLimit = 100, eventIdLimit = 300;
/** One JSON value per line over a private pipe. Both sides may be of different age, so unknown lines end the connection. */
export const lineLimit = 1024 * 1024;
export type ToPlugin =
    | {t: "start"; directory: string; main: string; id: string; version: string; definitions: SettingDefinition[]; settings: Stored}
    | {t: "settings"; settings: Stored}
    | {t: "invoke"; n: number; kind: string; id: string; method: string; args: unknown[]}
    | {t: "cancel"; n: number}
    | {t: "result"; n: number; ok: boolean; value?: unknown; error?: {code?: string; message: string}}
    | {t: "watch"; n: number; id: string; settings: unknown}
    | {t: "ping"} | {t: "stop"};

/** `<plugin>/<id>` of a contribution of the kind `choices`. */
export const choiceList = /^[a-z0-9][a-z0-9.-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/), title = z.string().trim().min(1).max(120);
const scalar = z.union([z.string().max(8000),z.number(),z.boolean()]);
const setting = z.strictObject({key:name,title,type:z.enum(settingTypes),choices:z.array(z.string().max(200)).max(100).optional(),
    default:scalar.optional(),description:z.string().max(500).optional(),address:z.boolean().optional(),required:z.boolean().optional(),choicesFrom:z.string().regex(choiceList).optional()});
const settings = z.array(setting).max(50);
const effect = z.enum(["read","write"]), schema = z.record(z.string(),z.unknown());
/** Only plain data that the core understands is kept. */
const data: Record<Provided,z.ZodType<Record<string,unknown>>> = {
    steps:z.strictObject({title,input:schema,output:schema,effect}),
    triggers:z.strictObject({title,settings,output:schema}),
    issueTrackers:z.strictObject({title,settings}),
    repositoryProviders:z.strictObject({title,settings}),
    sessionListeners:z.strictObject({events:z.array(z.string().regex(/^[a-z]+\.[A-Za-z]+$/)).min(1).max(20)}),
    gitActions:z.strictObject({title,target:z.enum(["checkout","commit"]),effect}),
    runtimes:z.strictObject({title}),
    environments:z.strictObject({title}),
    choices:z.strictObject({title,uses:z.array(z.string().min(1).max(100)).max(20).optional()}),
};
const listOf = <T extends Provided>(kind: z.ZodType<T>) => z.array(z.strictObject({kind,id:name,data:z.record(z.string(),z.unknown()),methods:z.array(z.string().max(40)).max(10)})).max(200);
const described = listOf(z.enum(provided));
const n = z.int().nonnegative();
const failure = z.object({code:z.string().max(60).transform(code => code || undefined).optional(),message:z.string()});
export const fromPlugin = z.discriminatedUnion("t",[
    z.strictObject({t:z.literal("ready"),contributions:z.unknown()}),
    z.strictObject({t:z.literal("contributions"),contributions:z.unknown()}),
    z.strictObject({t:z.literal("failed"),message:z.string()}),
    z.strictObject({t:z.literal("fatal"),message:z.string()}),
    z.strictObject({t:z.literal("problem"),message:z.string()}),
    /** `finished` with an error: the code did its work, only its result could not be sent. */
    z.strictObject({t:z.literal("done"),n,ok:z.boolean(),value:z.unknown().optional(),error:failure.optional(),finished:z.literal(true).optional()}),
    z.strictObject({t:z.literal("call"),n,operation:z.string().max(nameLimit),input:z.unknown().optional()}),
    z.strictObject({t:z.literal("emit"),n,event:z.strictObject({id:z.string().min(1).max(eventIdLimit),data:z.unknown().optional(),at:z.int().optional()})}),
    z.strictObject({t:z.literal("pong")}),
]);
export type FromPlugin = z.infer<typeof fromPlugin>;

/** What a later CCC stored can have kinds that this one does not know. */
export const storedContributions = listOf(z.string().min(1) as unknown as z.ZodType<Provided>);
export function readContributions(value: unknown): Described[] {
    const list = described.safeParse(value);
    if (!list.success) throw new Error("등록 정보의 형식이 올바르지 않습니다: " + list.error.issues[0].path.join("."));
    return list.data.map(item => {
        const parsed = data[item.kind].safeParse(item.data);
        if (!parsed.success) throw new Error(item.kind + " " + item.id + "의 " + (parsed.error.issues[0].path.join(".") || "값") + " 항목을 확인하세요.");
        return {...item,data:parsed.data};
    });
}

/** `broken` is called once for a line that is too long or no JSON. Nothing is read after that. */
export function lines(socket: Socket, handle: (value: unknown) => void, broken: () => void) {
    let parts: Buffer[] = [], length = 0, dead = false;
    socket.on("data",(chunk: Buffer) => {
        for (let start = 0; !dead && start < chunk.length;) {
            const end = chunk.indexOf(10,start), piece = chunk.subarray(start,end < 0 ? undefined : end);
            parts.push(piece);
            length += piece.length;
            if (length > lineLimit) { dead = true; parts = []; return broken(); }
            if (end < 0) return;
            const text = Buffer.concat(parts,length).toString("utf8");
            parts = []; length = 0; start = end + 1;
            let value;
            try { value = JSON.parse(text) as unknown; } catch { dead = true; return broken(); }
            handle(value);
        }
    });
    return () => { dead = true; parts = []; };
}
