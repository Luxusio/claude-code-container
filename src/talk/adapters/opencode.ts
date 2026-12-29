import { homedir } from "node:os";
import { join } from "node:path";
import { ownToolFolder } from "../../home-layout.js";
import { rowsOf, type Wanted } from "../../agent/adapters/past-database.js";
import { openCodeFiles } from "../../agent/adapters/past-tools.js";
import { openCodeTelling, openCodeTold } from "../domain/opencode.js";
import type { KeptPlace } from "../domain/entry.js";

const place = ".local/share/opencode";
const shared = () => join(process.env.XDG_DATA_HOME || join(homedir(),".local/share"),"opencode");
/** Of a long conversation only the end is read. */
const most = {messages:1500,parts:4000};
const about = (state: string) => Object.fromEntries(openCodeTelling.map((key,i) => ["about" + i,["data",state + "." + key]] as const));

/** The tables of version 1 and of version 2. After an update a conversation can be in both, and the later ones count. */
function wantedOf(id: string): Wanted[] {
    const own = {session_id:"= '" + id + "'"};
    return [
        {table:"message",columns:{id:"id",at:"time_created",place:"time_created"},where:own,newest:{by:"time_created",most:most.messages},
            json:{role:["data","$.role"],error:["data","$.error.name"],status:["data","$.error.data.statusCode"],summary:["data","$.summary"]}},
        {table:"part",columns:{id:"id",message:"message_id",at:"time_created"},where:own,newest:{by:"time_created",most:most.parts},
            json:{type:["data","$.type"],text:["data","$.text"],synthetic:["data","$.synthetic"],ignored:["data","$.ignored"],tool:["data","$.tool"],state:["data","$.state.status"],...about("$.state.input")}},
        {table:"session_message",columns:{id:"id",role:"type",at:"time_created",place:"seq"},where:{...own,type:"in ('user','assistant','compaction')"},newest:{by:"seq",most:most.messages},
            json:{text:["data","$.text"],error:["data","$.error.type"],status:["data","$.error.status"],state:["data","$.status"]}},
        {table:"session_part",columns:{id:"ordinal",place:"ordinal",message:"message_id",type:"type",at:"time_created"},where:own,newest:{by:"time_created",most:most.parts},
            json:{text:["data","$.text"],tool:["data","$.name"],state:["data","$.state.status"],...about("$.state.input")}},
    ];
}
/** The databases in which a conversation of this place can be. Containers from the time when these shared the folder of this computer left theirs there. */
export async function openCodePlaces({environment,profile}: KeptPlace) {
    if (environment !== "docker") return (await openCodeFiles(shared())).map(path => ({path,root:undefined}));
    const own = ownToolFolder(place,profile);
    return [...(await openCodeFiles(own,false)).map(path => ({path,root:own})),...(await openCodeFiles(shared(),false)).map(path => ({path,root:undefined}))];
}
/** What this conversation holds, or undefined if it is in none of these. `more`: something came before. */
export async function openCodeKept(places: readonly {path: string; root: string | undefined}[], id: string) {
    for (const {path,root} of places) {
        const rows = await rowsOf(path,wantedOf(id),root), of = (table: string) => rows.filter(r => r.table === table);
        const isNew = of("session_message").length > 0, messages = of(isNew ? "session_message" : "message"), parts = of(isNew ? "session_part" : "part");
        if (!messages.length) continue;
        return {told:openCodeTold(messages.map(m => isNew && m.role === "compaction" ? {...m,status:m.state} : m),parts),more:messages.length >= most.messages || parts.length >= most.parts};
    }
    return undefined;
}
