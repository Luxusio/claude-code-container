import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bindMountArgs, runtimeCli, runtimeSpawnSync } from "../../container-runtime.js";
import { runDir } from "../../home-layout.js";
import { assertBindMountSourceIdentity, bindMountSourceIdentityDigest, captureBindMountSourceIdentity } from "./container-mount-observations.js";
import { changesFor, mountedAt, type AttachedFolder, type Recorded } from "../domain/attached-folders.js";

/** A container with this label was made without its project folder. CCC attaches that after every start. */
export const FOLDERS_LABEL = "ccc.folders", ATTACHED = "attached";
const done = "ccc-attach-ok";
/** The end of the helper when a folder is not where CCC put it. It has changed nothing then. */
const moved = 4;

/** Runs beside the engine, not in the container. It takes the folders that it was started with, enters only the mounts of the
 *  container and puts them there, with everything that is mounted below them. The container itself gets no further rights.
 *  Arguments: the process of the container, then "= <target>" to take away what stands there for certain, "- <target>" for what may
 *  stand there, and "rw|ro <target>" for /ccc-src/0, 1, … in order. What is mounted is asked of the kernel, never of the container. */
const helper = String.raw`
use strict; my ($pid,@todo)=@ARGV; my $m=(split " ",qx(uname -m))[0];
my ($setns,$umount)= $m eq "x86_64" ? (308,166) : $m eq "aarch64" ? (268,39) : die "unknown processor $m\n";
open(my $list,"<","/proc/$pid/mountinfo") or die "container: $!\n";
sub mounted { my %at; seek($list,0,0); while (<$list>) { my $path=(split / /)[4]; $path =~ s/\\([0-7]{3})/chr oct $1/ge; $at{$path}++ } %at or die "container: no mounts\n"; return $at{$_[0]} || 0 }
sub ok { my ($what,$r)=@_; if ($r < 0) { print STDERR "$what: $!\n"; exit 3 } return $r }
my (@steps,$n); $n=0; my $none="";
while (@todo) { my ($how,$to)=splice(@todo,0,2);
  if ($how eq "=" && !mounted($to)) { print STDERR "$to\n"; exit ${moved} }
  if ($how eq "-" || $how eq "=") { push @steps,[$how,$to]; next }
  my $from="/ccc-src/".$n++; my $tree=ok("open_tree $to",syscall(428,-100,$from,0x88001));
  if ($how eq "ro") { my $a=pack("Q4",1,0,0,0); ok("read-only $to",syscall(442,$tree,$none,0x9000,$a,32)) }
  push @steps,[$how,$to,$tree,-d $from ? 1 : 0,join ":",(stat $from)[0,1]] }
open(my $ns,"<","/proc/$pid/ns/mnt") or die "container: $!\n"; opendir(my $root,"/proc/$pid/root") or die "container: $!\n";
ok("setns",syscall($setns,fileno($ns),0x20000)); chdir($root) or die "root: $!\n"; chroot(".") or die "root: $!\n"; chdir("/");
for (@steps) { my ($how,$to,$tree,$dir,$same)=@$_;
  if ($how eq "-" || $how eq "=") { my $all=mounted($to); ok("umount $to",syscall($umount,$to,10)) for 1..$all;
    mounted($to) and die "$to: it is still there\n"; rmdir $to; next }
  my @parts=split m{/},substr($to,1); my $last=pop @parts; my $at="";
  for (@parts) { $at.="/$_"; mkdir $at,0755 } if ($dir) { mkdir $to,0755 } elsif (!-e $to) { open(my $f,">",$to) or die "$to: $!\n" }
  ok("move_mount $to",syscall(429,$tree,$none,-100,$to,4));
  join(":",(stat $to)[0,1]) eq $same or die "$to: another folder is there\n"; mounted($to) or die "$to: it is not there\n" }
print "${done}\n";
`;

/** `host`: the folder that could not be attached, if only one was meant. */
export class FolderAttachError extends Error {
    constructor(readonly reason: string, readonly host?: string, leaving = false) {
        super(`${host ? `The folder ${host}` : "A folder"} could not be ${leaving ? "taken away from" : "connected to"} the container: ${reason}`);
        this.name = "FolderAttachError";
    }
}
/** `certain`: these stand there, or somebody has moved them. */
function run(image: string, pid: string, folders: AttachedFolder[], gone: string[] = [], certain: ReadonlySet<string> = new Set()): {problem: string; moved?: string} | undefined {
    const result = runtimeSpawnSync(["run","--rm","--pull","never","--privileged","--pid","host","--userns","host","--network","none","--user","root",
        "--label","ccc.helper=folders",...folders.flatMap((f,i) => bindMountArgs(f.host,"/ccc-src/" + i)),"--entrypoint","/usr/bin/perl",image,"-e",helper,
        pid,...gone.flatMap(target => [certain.has(target) ? "=" : "-",target]),...folders.flatMap(f => [f.readonly ? "ro" : "rw",f.target])],
    {encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:60_000,killSignal:"SIGKILL"});
    if (result.status === 0 && String(result.stdout).trim() === done) return undefined;
    const problem = (String(result.stderr ?? "").trim() || result.error?.message || "no answer").slice(-1000);
    return result.status === moved ? {problem,moved:problem} : {problem};
}

let supported: boolean | undefined;
/** Whether this engine lets CCC attach folders later. Otherwise a container gets them when it is made. */
export function canAttachFolders(image: string): boolean {
    if (runtimeCli() !== "docker") return false;
    // Enters the mounts of the engine's own first process and changes nothing there.
    supported ??= run(image,"1",[]) === undefined;
    return supported;
}

const recordFile = (id: string) => join(runDir(),"attached",id + ".json");
/** `unsure`: places of a change that did not end. Something may stand there. */
function recorded(id: string, started: string): {folders: Recorded[]; unsure: string[]} {
    try {
        const saved = JSON.parse(readFileSync(recordFile(id),"utf8")) as {started?: string; folders?: Recorded[]; unsure?: string[]};
        // A restart takes all of them away.
        if (saved.started === started) return {folders:Array.isArray(saved.folders) ? saved.folders : [],unsure:Array.isArray(saved.unsure) ? saved.unsure : []};
    } catch { /* nothing was attached */ }
    return {folders:[],unsure:[]};
}
function record(id: string, started: string, folders: Recorded[], unsure: string[] = []) {
    const folder = join(runDir(),"attached");
    mkdirSync(folder,{recursive:true,mode:0o700});
    writeFileSync(recordFile(id),JSON.stringify({started,folders,...(unsure.length ? {unsure} : {})}),{mode:0o600});
}
/** `mounted` is what the container itself says. That is enough to see whether something has to be attached, because only the container
 *  is worse off if it is wrong. Whether a folder was taken away is not decided by it. */
function look(id: string) {
    const state = runtimeSpawnSync(["inspect",id,"--format","{{.State.Pid}} {{.State.StartedAt}} {{.Image}}"],{encoding:"utf8",timeout:10_000,killSignal:"SIGKILL"});
    const [pid = "0",started = "",image = ""] = String(state.stdout ?? "").trim().split(" ");
    if (state.status !== 0 || !/^[1-9]\d*$/.test(pid)) return undefined;
    const mounts = runtimeSpawnSync(["exec",id,"cat","/proc/1/mountinfo"],{encoding:"utf8",timeout:10_000,killSignal:"SIGKILL"});
    return {pid,started,image,mounted:mountedAt(mounts.status === 0 ? String(mounts.stdout) : "")};
}

/** Makes these folders, and no others that CCC attached before, available in a running container. Throws if one is missing afterwards. */
export function attachFolders(id: string, folders: readonly AttachedFolder[]): void {
    const now = look(id);
    if (!now) throw new FolderAttachError("the container is not running");
    const wanted = folders.map((folder): Recorded & {proof: ReturnType<typeof captureBindMountSourceIdentity>} => {
        // Docker Desktop makes an empty folder where none is, so it has to be there before.
        try {
            const proof = captureBindMountSourceIdentity(folder.host);
            return {...folder,identity:bindMountSourceIdentityDigest(proof),proof};
        } catch { throw new FolderAttachError("it does not exist or cannot be read",folder.host); }
    });
    const {folders:before,unsure} = recorded(id,now.started), {gone,add} = changesFor(wanted,before,now.mounted,unsure);
    if (!gone.length && !add.length) return;
    const saved = (): Recorded[] => wanted.map(({proof:_proof,...rest}) => rest);
    // Whatever happens now, nothing of it may count as attached before it is.
    record(id,now.started,before.filter(b => !gone.includes(b.target)),[...new Set([...unsure,...gone])]);
    for (const {host,proof} of add) assertBindMountSourceIdentity(host,proof);
    const failed = run(now.image,now.pid,add,gone,new Set(before.map(b => b.target)));
    if (failed?.moved) {
        record(id,now.started,before,unsure);
        throw new FolderAttachError("its place was changed inside the container. Stop the container, then nothing of it can reach the folder",before.find(b => b.target === failed.moved)?.host,true);
    }
    if (failed) throw new FolderAttachError(failed.problem,add.length === 1 ? add[0].host : undefined);
    for (const {host,proof} of add) assertBindMountSourceIdentity(host,proof);
    record(id,now.started,saved());
}

/** Changes what stands in a running container and leaves the rest as it is. */
export function changeAttached(id: string, change: (before: AttachedFolder[]) => AttachedFolder[]): void {
    const now = look(id);
    if (!now) throw new FolderAttachError("the container is not running");
    attachFolders(id,change(recorded(id,now.started).folders.map(({identity:_identity,...folder}) => folder)));
}

/** Whether CCC attached anything to this container at any time. */
export const attachedBefore = (id: string) => existsSync(recordFile(id));

/** Whether these places are attached now. A container that somebody else restarted has none of them. */
export function hasFolders(id: string, targets: readonly string[]): boolean {
    const now = look(id);
    if (!now) return false;
    const known = new Set(recorded(id,now.started).folders.map(r => r.target));
    return targets.every(target => known.has(target) && now.mounted.has(target));
}

/** Forgets containers that are gone. */
export function forgetAttached(exists: (id: string) => boolean) {
    let names: string[];
    try { names = readdirSync(join(runDir(),"attached")); } catch { return; }
    for (const name of names) if (!exists(name.replace(/\.json$/,""))) rmSync(join(runDir(),"attached",name),{force:true});
}
