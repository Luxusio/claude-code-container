// Every format of a state file below ~/.ccc/server is recorded with its version. An earlier CCC refuses a later version, but takes a changed
// file with the same version for its own: it removes what it does not know, or calls the file damaged.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { computerStore, identityStore } from "../server/composition/computer-store.js";
import { z } from "zod";
import "../account/adapters/store.js";
import * as queue from "../agent/adapters/queue-file.js";
import * as reports from "../agent/adapters/reports.js";
import * as said from "../agent/adapters/said-file.js";
import { savedState } from "../agent/adapters/server.js";
import "../container-folders.js";
import { appletStore, proposalStore } from "../applet/adapters/store.js";
import { assistantState } from "../assistant/adapters/store.js";
import { pastEvents } from "../automation/adapters/past-events.js";
import { fileRuns } from "../automation/adapters/run-store.js";
import * as automation from "../automation/adapters/state.js";
import "../automation/adapters/webhook.js";
import { startStore } from "../board/adapters/store.js";
import { browserStore, noteStore, phoneStore } from "../borrow/adapters/store.js";
import { documentStore } from "../dashboard/adapters/store.js";
import * as environment from "../environment/adapters/state.js";
import "../git/adapters/points.js";
import "../git/adapters/settings.js";
import { sessionNotices } from "../inbox/adapters/sessions.js";
import { noticeStore } from "../inbox/adapters/store.js";
import * as integration from "../integration/adapters/store.js";
import { runningServers } from "../plugin/adapters/leftovers.js";
import * as plugin from "../plugin/adapters/state.js";
import { registry } from "../project/adapters/store.js";
import { nativeStore } from "../repository/adapters/store.js";
import { archivedTalks } from "../server/adapters/archived-talks.js";
import { closedSessions, laterArchives, restoredSessions } from "../server/adapters/closed.js";
import type { JsonStoreOptions } from "../server/adapters/json-store.js";
import { sessionNames } from "../server/adapters/names.js";
import { descriptor as server, linksVersion } from "../server/adapters/state.js";
import { readOperations } from "../server/composition/operations.js";
import { taskStore } from "../task/adapters/store.js";
import { shownStore } from "../talk/adapters/shown.js";
import { threadStore } from "../thread/adapters/store.js";
import "../tool/adapters/local.js";
import { descriptor as owner, journal } from "../terminal/adapters/state.js";
import "../tool/adapters/local.js";
import { record as move } from "../workspace/adapters/moves.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

interface Format { version: number; schema: z.ZodType; migrate?: unknown }
const stores = vi.hoisted(() => [] as JsonStoreOptions<never>[]);
vi.mock("../server/adapters/json-store.js",async original => {
    const real = await original<typeof import("../server/adapters/json-store.js")>();
    return {...real,jsonStore:(options: JsonStoreOptions<never>) => { stores.push(options); return real.jsonStore(options); }};
});

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", now = () => 0, report = (error: unknown) => { throw error; };
/** Stores that exist only once somebody asks for them. The others are made when their source is loaded. */
function makeStores() {
    for (const make of [appletStore,proposalStore,automation.ruleStore,automation.sessionStore,automation.beforeStore,startStore,browserStore,noteStore,phoneStore,documentStore,environment.settingsStore,
        environment.operationStore,environment.requestStore,noticeStore,integration.settingsStore,integration.roomStore,integration.recordStore,integration.secretStore,
        plugin.stateStore,plugin.secretStore,runningServers,nativeStore,archivedTalks,closedSessions,laterArchives,restoredSessions,readOperations]) make();
    computerStore();
    identityStore();
    assistantState(0);
    taskStore(id);
    threadStore(id);
    shownStore(id);
    pastEvents.read(id);
    fileRuns(now,report).create(id,{type:"created"} as never);
    sessionNames({enabled:() => false,report});
    sessionNotices({} as never,{} as never,() => false);
}
const versioned = (schema: z.ZodObject<{version: z.ZodLiteral<number>}>): Format => ({version:schema.shape.version.value,schema});
/** Files with a version of their own. */
const others: Record<string,Format> = {
    "messages/<id>.json":versioned(queue.content),"said/<id>.json":versioned(said.content),
    "reports/<id>.json":versioned(reports.content),"reports/<id>.input.json":versioned(reports.task),
    "projects.json":versioned(registry),"state/server.json":versioned(server),"state/coordinator-<id>.json":{version:linksVersion,schema:savedState},
    "pty/owner.json":{version:1,schema:owner},"pty/sessions.json":versioned(journal),
    "workspaces/<id>.json":{version:1,schema:move},
};
/** Files without a version. CCC makes a new one whenever it cannot read them. */
const replaceable = ["state/page.json","repositories/git-<id>.run.json"];

const recordFile = fileURLToPath(new URL("./fixtures/state-formats.json",import.meta.url));
type Recorded = Record<string,Record<string,unknown>>;
const recorded = (existsSync(recordFile) ? JSON.parse(readFileSync(recordFile,"utf8")) : {}) as Recorded;
const recording = process.env.CCC_RECORD_FORMATS === "1";

function sorted(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sorted);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value).sort(([a],[b]) => a < b ? -1 : 1).map(([key,inner]) => [key,sorted(inner)]));
}
/** What a file may hold, as JSON Schema. Shows everything except rules that are functions. */
function describeFormat(schema: z.ZodType): unknown {
    // Forms hold each other, so each is written once.
    const names = new Map<z.ZodType,string>(), forms: Record<string,unknown> = {};
    const describe = (part: z.ZodType) => {
        const {$schema:_,...format} = z.toJSONSchema(part,{io:"input",unrepresentable:"any",override({jsonSchema}) {
            // How zod checks a UUID is not part of the format.
            if (jsonSchema.format === "uuid") delete jsonSchema.pattern;
            const own = (jsonSchema as {forms?: z.ZodType}).forms;
            if (!own) return;
            let name = names.get(own);
            if (!name) {
                names.set(own,name = "form " + (names.size + 1));
                forms[name] = describe(own);
            }
            Object.assign(jsonSchema,{forms:name});
        }});
        return format;
    };
    const format = describe(schema);
    return sorted(JSON.parse(JSON.stringify(names.size ? {...format,forms} : format)));
}
function problem(file: string, {version,schema,migrate}: Format, known: Record<string,unknown> = {}): string | undefined {
    const latest = Math.max(0,...Object.keys(known).map(Number));
    if (version < latest) return file + ": version " + version + " is older than the recorded version " + latest + ".";
    if (version > 1 && latest > 0 && version > latest && others[file] === undefined && !migrate) return file + ": version " + version + " needs a `migrate` that reads version " + latest + ".";
    if (!Object.hasOwn(known,version)) return file + ": version " + version + " is not recorded. Run this test once with CCC_RECORD_FORMATS=1 and commit the record.";
    if (JSON.stringify(sorted(known[version])) !== JSON.stringify(describeFormat(schema))) return file + ": the format changed, but the version is still " + version
        + ". Raise the version and let `migrate` read version " + version + ". Then run this test once with CCC_RECORD_FORMATS=1 and commit the record.";
    return undefined;
}

const formats: Record<string,Format> = {...others};
let home: string;
beforeAll(() => {
    home = temporaryHome();
    vi.stubEnv("HOME",home);
    vi.stubEnv("USERPROFILE",home);
    makeStores();
    for (const {file,version,schema,migrate} of stores) formats[file.replace(id,"<id>").replace("/aa.json","/<id>.json")] = {version,schema,migrate};
    if (!recording) return;
    // Adds what is missing and never changes what is there, because somebody may have files of that version.
    for (const [file,{version,schema}] of Object.entries(formats)) (recorded[file] ??= {})[version] ??= describeFormat(schema);
    writeFileSync(recordFile,JSON.stringify(sorted(recorded),undefined,1) + "\n");
});
afterAll(() => {
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
});

it("has a new version for every changed format",() => {
    expect(Object.entries(formats).map(([file,format]) => problem(file,format,recorded[file])).filter(Boolean)).toEqual([]);
});

it("knows the format of every state file in the document",() => {
    const document = readFileSync(join(dirname(recordFile),"../../../doc/server/REQ__access-and-data.md"),"utf8");
    const cells = document.slice(document.indexOf("## State files")).split("\n").filter(line => line.startsWith("| `")).map(line => line.split("|")[1]);
    const named = cells.flatMap(cell => [...cell.matchAll(/`([^`]+)`/g)].map(([,file]) => file)).map(file => file === "automation-ended/" ? file + "<id>.json" : file)
        .filter(file => file.endsWith(".json")).map(file => file.replace(/<\w+>/,"<id>"));
    expect([...Object.keys(formats),...replaceable].sort()).toEqual([...new Set(named)].sort());
    expect(Object.keys(recorded).sort()).toEqual(Object.keys(formats).sort());
});

it("notices each kind of change",() => {
    const before = z.object({name:z.string().max(5),kind:z.enum(["a"])}), known = {1:describeFormat(before)};
    const changed = {field:before.extend({more:z.string().optional()}),choice:before.extend({kind:z.enum(["a","b"])}),limit:before.extend({name:z.string().max(6)})};
    expect(problem("x.json",{version:1,schema:before},known)).toBeUndefined();
    for (const [name,schema] of Object.entries(changed)) {
        expect(problem("x.json",{version:1,schema},known),name).toContain("the format changed, but the version is still 1");
        expect(problem("x.json",{version:2,schema},known),name).toContain("needs a `migrate` that reads version 1");
        const migrate = (content: unknown) => content;
        expect(problem("x.json",{version:2,schema,migrate},known),name).toContain("version 2 is not recorded");
        expect(problem("x.json",{version:2,schema,migrate},{...known,2:describeFormat(schema)}),name).toBeUndefined();
    }
    expect(problem("x.json",{version:1,schema:before},{...known,2:known[1]})).toContain("older than the recorded version 2");
});

it("sees the tests of an automation, which are read by a function",() => {
    const {schema} = formats["automation/rules.json"];
    expect(JSON.stringify(describeFormat(schema))).toContain('"not-equals"');
});
