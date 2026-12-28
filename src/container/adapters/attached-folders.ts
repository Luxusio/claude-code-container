import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createBelow, removeBelow } from "@ccc/safe-files";
import { writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { bindMountArgs, isContainerHostRemote, runtimeCli, runtimeSpawnSync } from "../../container-runtime.js";
import { recordContainerFolders } from "../../container-folders.js";
import { runDir } from "../../home-layout.js";
import { assertBindMountSourceIdentity, bindMountSourceIdentityDigest, captureBindMountSourceIdentity, mountMarkerName } from "./container-mount-observations.js";
import { tooDeep } from "../domain/folder-depth.js";
import { changesFor, mountedAt, type AttachedFolder, type Recorded } from "../domain/attached-folders.js";

/** A container with this label was made without its project folder. CCC attaches that after every start. */
export const FOLDERS_LABEL = "ccc.folders", ATTACHED = "attached";
const done = "ccc-attach-ok";
/** The end of the helper when a folder is not where CCC put it, and only the place is known. */
const moved = 4;
/** How it ends before it changed anything, because a folder is not proved to be the one that CCC saw. */
const another = 5;

/** Runs beside the engine, not in the container. It takes the folders that it was started with, enters only the mounts of the
 *  container and puts them there, with everything that is mounted below them. The container itself gets no further rights.
 *  What is mounted is asked of the kernel, never of the container.
 *
 *  Arguments: the process of the container, then steps of three: what, place, mount. A mount is "<id> <device of its files>
 *  <device as in mountinfo> <root>", so it is found again wherever it stands.
 *  "=": take away what stands there for certain. "-": what may stand there. "?": a mount that was taken
 *  away before while a program used it. Nothing is done about it, but it is no other folder. "~": a place that the container is meant to have. "rw", "ro": attach /ccc-src/0, 1, … in this order.
 *  Instead of a mount they have "<how> <device> <inode> <path>" of the folder that CCC saw. How: "1" if the engine runs on this
 *  system, "0" if not, "r" if not and nothing can be written there, the name of a file that CCC put into the folder, or
 *  "p" if CCC could put none there, so that only the path can tell. After the path
 *  it stands once more in the other spelling of its accents. Another folder is not attached.
 *  Without steps it prints the mounts.
 *
 *  Says for each step by number: "tree" the mount that will be attached, "there", "undone", "gone", and "held" for a mount that a
 *  program still uses. The kernel refuses to take such a mount away in the ordinary way, which leaves no gap between looking and doing. */
const helper = String.raw`
use strict; $|=1; my ($pid,@todo)=@ARGV; my $m=(split " ",qx(uname -m))[0];
my ($setns,$umount)= $m eq "x86_64" ? (308,166) : $m eq "aarch64" ? (268,39) : die "unknown processor $m\n";
opendir(my $proc,"/proc") or die "proc: $!\n"; chdir($proc) or die "proc: $!\n";
open(my $list,"<","$pid/mountinfo") or die "container: $!\n";
if (!@todo) { print <$list>; exit 0 }
sub ok { my ($what,$r)=@_; if ($r < 0) { print STDERR "$what: $!\n"; exit 3 } return $r }
sub parse { map { my @f=split / /; my $at=$f[4]; $at =~ s/\\([0-7]{3})/chr oct $1/ge; {id=>$f[0],over=>$f[1],src=>"$f[2] $f[3]",at=>$at} } @_ }
sub mounts { seek($list,0,0); my @all=parse(<$list>); @all or die "container: no mounts\n"; return @all }
sub below { my ($path,$folder)=@_; return $path eq $folder || index($path,$folder eq "/" ? "/" : "$folder/") == 0 }
sub within { my ($d,$r)=split / /,$_[0]; my ($e,$o)=split / /,$_[1]; return $d eq $e && below($r,$o) }
sub source { my @k=split / /,$_[0]; return "$k[2] $k[3]" }
sub mountid { open(my $i,"<","self/fdinfo/".fileno($_[0])) or die "fdinfo: $!\n"; for (<$i>) { return $1 if /^mnt_id:\s*(\d+)/ } die "no mount ID\n" }
sub pause { select(undef,undef,undef,0.2) }
my (@steps,@known,$n); $n=0; my $none="";
open(my $self,"<","self/mountinfo") or die "mounts: $!\n"; my %source=map { $_->{at}=>$_->{src} } parse(<$self>);
# On another system the numbers can differ, but not how the folder is called there without any link on the way.
sub same { my ($from,$key)=@_; my ($here,$dev,$ino,$path)=split / /,$key,4; my @is=stat $from or return 0;
  return $is[1] eq $ino && $is[0] eq $dev if $here eq "1"; return 1 if $is[1] eq $ino || $here =~ /^\./ && -f "$from/$here";
  # An engine that does not see the folder makes an empty one at the same path.
  return 0 if $here !~ /^[pr]$/;
  my $root=(split / /,$source{$from},2)[1]; $root =~ s/\\([0-7]{3})/chr oct $1/ge; for ($root,$path) { utf8::decode($_); $_=lc }
  # The folder is a whole volume there. That says nothing about which one, unless it is a drive or nobody can prepare another one.
  return $here eq "r" || $path =~ m{^[a-z]:/?(\n|$)} if $root eq "/";
  return grep { length >= length $root && substr($_,-length $root) eq $root } split /\n/,$path }
for (my $i=0; @todo; $i++) { my ($how,$to,$key)=splice(@todo,0,3);
  if ($how eq "~") { push @known,$to; next }
  my $step={i=>$i,how=>$how,to=>$to,key=>$key}; push @steps,$step;
  next if $how !~ /^r/;
  my $from="/ccc-src/".$n++; if (!same($from,$key)) { print STDERR "$to: another folder is in its place now\n"; exit ${another} }
  my $tree=ok("open_tree $to",syscall(428,-100,$from,0x88001));
  if ($how eq "ro") { my $a=pack("Q4",1,0,0,0); ok("read-only $to",syscall(442,$tree,$none,0x9000,$a,32)) }
  open(my $fh,"<&=",$tree) or die "tree: $!\n"; my @about=stat $from; my $id=mountid($fh);
  @$step{qw(tree fh dir id)}=($tree,$fh,-d $from ? 1 : 0,$id);
  print "tree $i ",join(" ",$id,$about[0],$source{$from}),"\n" }
open(my $ns,"<","$pid/ns/mnt") or die "container: $!\n"; opendir(my $root,"$pid/root") or die "container: $!\n";
ok("setns",syscall($setns,fileno($ns),0x20000)); chdir($root) or die "root: $!\n"; chroot(".") or die "root: $!\n"; chdir("/");

# Where the mount of this step stands now.
sub place { my ($s)=@_; my @all=mounts(); if ($s->{key}) { my ($id)=split / /,$s->{key}; my $src=source($s->{key});
    for (@all) { return $_->{at} if $_->{id} == $id && $_->{src} eq $src } }
  for (@all) { return $s->{to} if $_->{at} eq $s->{to} } return undef }
# Ordinary first. Whoever stands in it, has a file of it open or got one handed over makes that fail.
sub take { my ($s)=@_; my $at=place($s); my $waits=0;
  if (!defined $at && $s->{how} eq "=" && !$s->{key}) { print STDERR "$s->{to}\n"; exit ${moved} }
  $s->{lost}=1 if $s->{key} && !grep { $_->{id} == (split / /,$s->{key})[0] } mounts();
  for (my $i=0; defined($at=place($s)); $i++) { $i < 500 or die "$s->{to}: it is still there\n";
    my @here=grep { below($_->{at},$at) } mounts(); my %over=map { $_->{over}=>1 } @here; my ($top)=grep { !$over{$_->{id}} } @here; $top or next;
    my $key=join " ",$top->{id},(stat $top->{at})[0] || 0,$top->{src};
    if (syscall($umount,$top->{at},8) == 0) { push @{$s->{was}},$key; next }
    if (!$!{EBUSY} || $waits < 5) { $waits++; pause(); next }
    if (syscall($umount,$top->{at},10) == 0) { push @{$s->{was}},$key; push @{$s->{held}},$key } } }
use Errno;
for my $s (@steps) { my $to=$s->{to};
  if ($s->{how} eq "?") { next }
  if ($s->{how} eq "-" || $s->{how} eq "=") { take($s); print "gone $s->{i}\n"; print "held $s->{i} $_\n" for @{$s->{held} || []}; next }
  my @parts=split m{/},substr($to,1); my $last=pop @parts; my $at="";
  for (@parts) { $at.="/$_"; mkdir $at,0755 } if ($s->{dir}) { mkdir $to,0755 } elsif (!-e $to) { open(my $f,">",$to) or die "$to: $!\n" }
  ok("move_mount $to",syscall(429,$s->{tree},$none,-100,$to,4));
  # A program in the container can rename a folder on the way at the same moment.
  my ($is)=grep { $_->{id} == $s->{id} } mounts();
  if (!$is || $is->{at} ne $to) {
    for (1..50) { ($is)=grep { $_->{id} == $s->{id} } mounts(); last if !$is; syscall($umount,$is->{at},10) }
    print "undone $s->{i}\n" if !$is; die "$to: its place was changed at the same moment\n" }
  print "there $s->{i}\n" }

# What else has it: a copy that a program made for itself, and whoever still uses that.
my @look=grep { $_->{how} =~ /^[-=]/ && !$_->{held} } @steps;
if (@look) { chdir($proc) or die "proc: $!\n"; my @main=mounts(); my %known=map { $_=>1 } @known;
  my @may=map { $_->{src} } grep { $known{$_->{at}} } @main;
  my $group=sub { open(my $f,"<","$_[0]/cgroup") or return ""; my ($last)=reverse <$f>; chomp $last; return (split /:/,$last,3)[2] };
  my $space=readlink("$pid/ns/pid"); my $own=$group->($pid); rewinddir($proc);
  my @all=grep { /^\d+$/ && ((readlink("$_/ns/pid") || "") eq $space || $own =~ /[0-9a-f]{64}/ && below($group->($_),$own)) } readdir($proc);
  my $copies=sub { my ($its,$s)=@_; return map { my $k=$_; grep { my $c=$_; within($c->{src},source($k)) && !grep { within($c->{src},$_) } @may } @$its } @{$s->{was} || []},$s->{key} || () };
  for my $p (@all) { open(my $f,"<","$p/mountinfo") or next; my @its=parse(<$f>); for my $s (@look) { $s->{lost}=1 if $copies->(\@its,$s) } }
  # Without the empty folder the kernel drops the copies that stand on it too. Whoever stands in one keeps it.
  $known{$_->{to}} || rmdir $_->{to} for @steps;
  my %left=map { $_->{i}=>$_ } @look;
  # Other folders are on the same disk. A mount that is known as one of them says nothing about this one.
  my %folder=map { (split / /)[0]=>1 } map { @{$_->{was} || []},$_->{key} && $_->{how} !~ /^r/ ? $_->{key} : () } @steps;
  for my $p (@all) { last if !%left; open(my $f,"<","$p/mountinfo") or next; my @its=parse(<$f>); my %listed=map { $_->{id}=>1 } @main,@its;
    my @loose;
    if (grep { $_->{lost} } values %left) { my %dev=map { $_=>1 } map { (split / /)[1] } map { @{$_->{was} || []},$_->{key} || () } values %left;
      for my $link (glob("$p/task/*/cwd $p/task/*/root $p/task/*/fd/* $p/map_files/*")) {
        if (!sysopen(my $h,$link,0x200000)) { die "$link: $!\n" if ($!{EACCES} || $!{EPERM}) && $link !~ /map_files/ }
        else { my $d=(stat $h)[0]; my $id=mountid($h); push @loose,[$d,$id] if $dev{$d} && !$listed{$id} } } }
    for my $s (values %left) { my @keys=(@{$s->{was} || []},$s->{key} || ()); my $used=$copies->(\@its,$s) ? $keys[0] : undef;
      for my $k (@keys) { my ($its,$dev)=split / /,$k; $used=$k if $s->{lost} && grep { $_->[0] == $dev && ($_->[1] == $its || !$folder{$_->[1]}) } @loose }
      if ($used) { print "held $s->{i} $used\n"; delete $left{$s->{i}} } } } }
print "${done}\n";
`;

/** `host`: the folder that could not be attached, if only one was meant. */
export class FolderAttachError extends Error {
    constructor(readonly reason: string, readonly host?: string, leaving = false) {
        super(`${host ? `The folder ${host}` : "A folder"} could not be ${leaving ? "taken away from" : "connected to"} the container: ${reason}`);
        this.name = "FolderAttachError";
    }
}
/** The folder was taken away, but a program that used it before still can. CCC never ends the container for that by itself. */
export class FolderInUseError extends FolderAttachError {
    constructor() { super("a program in there used it and can still have it. Stop the container to end that",undefined,true); this.name = "FolderInUseError"; }
}
/** One step of the helper. */
interface Step { how: "=" | "-" | "?" | "~" | "rw" | "ro"; target: string; mount?: string; host?: string }
/** What the helper said about the steps, by number. Also what it managed before it failed. */
interface Outcome { problem?: string; moved?: string; another?: true; said(what: "tree" | "there" | "undone" | "gone" | "held", step: number): string[]; output: string }
function run(image: string, pid: string, steps: readonly Step[]): Outcome {
    const hosts = steps.flatMap(s => s.host === undefined ? [] : [s.host]);
    const result = runtimeSpawnSync(["run","--rm","--pull","never","--privileged","--pid","host","--userns","host","--network","none","--user","root",
        "--label","ccc.helper=folders",...hosts.flatMap((host,i) => bindMountArgs(host,"/ccc-src/" + i)),"--entrypoint","/usr/bin/perl",image,"-e",helper,
        pid,...steps.flatMap(s => [s.how,s.target,s.mount ?? ""])],
    {encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:60_000,killSignal:"SIGKILL",maxBuffer:4 * 1024 * 1024});
    const output = String(result.stdout ?? ""), lines = output.split("\n");
    const said: Outcome["said"] = (what,step) => lines.filter(l => l === `${what} ${step}` || l.startsWith(`${what} ${step} `)).map(l => l.slice(`${what} ${step} `.length));
    if (result.status === 0 && (!steps.length || lines.includes(done))) return {said,output};
    const problem = (String(result.stderr ?? "").trim() || result.error?.message || "no answer").slice(-1000);
    return {said,output,problem,...(result.status === moved ? {moved:problem} : {}),...(result.status === another ? {another:true} : {})};
}

let supported: boolean | undefined;
/** Whether this engine lets CCC attach folders later. Otherwise a container gets them when it is made. */
export function canAttachFolders(image: string): boolean {
    if (runtimeCli() !== "docker") return false;
    // Enters the mounts of the engine's own first process and changes nothing there.
    supported ??= run(image,"1",[{how:"~",target:"/"}]).problem === undefined;
    return supported;
}

const recordFile = (id: string) => join(runDir(),"attached",id + ".json");
/** `unsure`: places of a change that did not end. Something may stand there. `held`: taken away while a program in the container
 *  used it. It stays here until the container has stopped: what a program passed on to another one can be out of sight. `damaged`: the file is there and cannot be read, so what was attached is not known. */
interface Saved { folders: Recorded[]; unsure: Place[]; held: Required<Place>[]; damaged?: true }
interface Place { target: string; mount?: string }
function recorded(id: string, started: string): Saved {
    const nothing: Saved = {folders:[],unsure:[],held:[]};
    try {
        const saved = JSON.parse(readFileSync(recordFile(id),"utf8")) as {started?: string; folders?: Recorded[]; unsure?: (string | Place)[]; held?: Required<Place>[]};
        // A restart takes all of them away, and ends whoever used them.
        if (saved.started !== started) return saved.started === undefined ? {...nothing,damaged:true} : nothing;
        const list = <T>(value: T[] | undefined) => Array.isArray(value) ? value : [];
        return {folders:list(saved.folders),unsure:list(saved.unsure).map(u => typeof u === "string" ? {target:u} : u),held:list(saved.held)};
    } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? nothing : {...nothing,damaged:true}; }
}
function record(id: string, started: string, {folders,unsure,held}: Saved) {
    mkdirSync(join(runDir(),"attached"),{recursive:true,mode:0o700});
    writeJsonFileAtomically(recordFile(id),{started,folders,...(unsure.length ? {unsure} : {}),...(held.length ? {held} : {})});
}
const silent = "Docker did not answer in time. What is attached stays as it is. Try again";
/** Undefined: the container does not run. Throws if Docker does not answer. */
function look(id: string) {
    const state = runtimeSpawnSync(["inspect",id,"--format","{{.State.Pid}} {{.State.StartedAt}} {{.Image}} {{json .Mounts}}"],{encoding:"utf8",timeout:10_000,killSignal:"SIGKILL"});
    if (state.status !== 0) {
        if (/no such/i.test(String(state.stderr ?? ""))) return undefined;
        throw new FolderAttachError(silent);
    }
    const [,pid,started,image,mounts] = /^(\d+) (\S+) (\S+) (.*)$/.exec(String(state.stdout).trim()) ?? [];
    if (!pid) throw new FolderAttachError(silent);
    const own = (JSON.parse(mounts) as {Destination: string}[] | null ?? []).map(m => m.Destination);
    return pid === "0" ? undefined : {pid,started,image,own};
}
/** What stands in the container, as it says itself. That is enough to see whether something has to be attached, because only the
 *  container is worse off if it is wrong. Whether a folder was taken away is not decided by it. Undefined: no answer, which must
 *  not count as nothing. */
function mountsOf(id: string): Set<string> | undefined {
    const mounts = runtimeSpawnSync(["exec",id,"cat","/proc/1/mountinfo"],{encoding:"utf8",timeout:10_000,killSignal:"SIGKILL"});
    const all = mountedAt(mounts.status === 0 ? String(mounts.stdout) : "");
    return all.has("/") ? all : undefined;
}

/** macOS and Linux can spell the same name in two ways. */
const spellings = (path: string) => path.includes("\n") ? "" : [...new Set([path,path.normalize("NFC"),path.normalize("NFD")])].join("\n");

/** Makes these folders, and no others that CCC attached before, available in a running container. Throws if one is missing afterwards.
 *  `withdrawn`: a place that must be empty then, whatever was written down about it. Throws if a program still uses what was there. */
export function attachFolders(id: string, folders: readonly AttachedFolder[], withdrawn?: string): void {
    const now = look(id);
    if (!now) throw new FolderAttachError("the container is not running");
    change(id,now,folders,recorded(id,now.started),() => false,withdrawn);
}
function change(id: string, now: NonNullable<ReturnType<typeof look>>, folders: readonly AttachedFolder[], before: Saved, stays: (folder: AttachedFolder) => boolean, withdrawn?: string) {
    type Seen = Recorded & {proof: ReturnType<typeof captureBindMountSourceIdentity>};
    const seen = ({host,target,readonly}: AttachedFolder): Seen => {
        if (tooDeep(host)) throw new FolderAttachError("it lies too deep below the drive for Docker Desktop. Move it to a shorter path, or take back its permission",host);
        // Docker Desktop makes an empty folder where none is, so it has to be there before.
        try {
            const proof = captureBindMountSourceIdentity(host);
            return {host,target,...(readonly ? {readonly} : {}),identity:bindMountSourceIdentityDigest(proof),proof};
        } catch { throw new FolderAttachError("it does not exist or cannot be read",host); }
    };
    const kept = (f: AttachedFolder) => stays(f) ? before.folders.find(b => b.target === f.target && b.host === f.host && !b.readonly === !f.readonly) : undefined;
    let wanted = folders.map((folder): Recorded | Seen => kept(folder) ?? seen(folder));
    let mounted = mountsOf(id);
    if (!mounted) {
        const {output,problem} = run(now.image,now.pid,[]);
        mounted = mountedAt(problem === undefined ? output : "");
        if (!mounted.has("/")) throw new FolderAttachError(silent);
    }
    const unsure = [...before.unsure,
        ...(withdrawn !== undefined && !before.folders.some(b => b.target === withdrawn) ? [{target:withdrawn}] : []),
        // Only CCC attaches something directly below /project. What Docker put there itself is no such folder.
        ...(before.damaged ? [...mounted].filter(at => /^\/project\/[^/]+$/.test(at) && !now.own.includes(at)).map(target => ({target})) : [])];
    const {gone,add:adding} = changesFor(wanted,before.folders,mounted,unsure.map(u => u.target));
    const add = adding.flatMap((f): Seen[] => {
        try { return ["proof" in f ? f : seen(f)]; }
        catch (error) {
            // One that is gone from the computer must not keep another one from being taken back.
            if (withdrawn === undefined) throw error;
            wanted = wanted.filter(w => w !== f);
            return [];
        }
    });
    if (!gone.length && !add.length && withdrawn === undefined) return;
    const native = process.platform === "linux" && !isContainerHostRemote();
    const steps: Step[] = [
        ...gone.flatMap((target): Step[] => {
            const own = before.folders.find(b => b.target === target);
            const mounts = [own,...unsure.filter(u => u.target === target)].flatMap(p => p?.mount ? [p.mount] : []);
            return mounts.length ? mounts.map(mount => ({how:"=",target,mount})) : [{how:own ? "=" : "-",target}];
        }),
        ...before.held.map((h): Step => ({how:"?",...h})),
        ...add.map((f): Step => ({how:f.readonly ? "ro" : "rw",target:f.target,host:f.host,
            mount:[native ? "1" : "0",f.proof.dev,f.proof.ino,spellings(f.proof.realpath.replaceAll("\\","/"))].join(" ")})),
        ...[...now.own,...wanted.map(w => w.target)].map((target): Step => ({how:"~",target}))];
    recordContainerFolders(add.flatMap(f => f.readonly ? [] : [f.host]));
    // Whatever happens now, nothing of it may count as attached before it is.
    record(id,now.started,{folders:before.folders.filter(b => !gone.includes(b.target)),held:before.held,
        unsure:[...unsure,...gone.map((target): Place => ({target,mount:before.folders.find(b => b.target === target)?.mount}))]});
    for (const {host,proof} of add) assertBindMountSourceIdentity(host,proof);
    let outcome = run(now.image,now.pid,steps);
    // Engines call the same folder by different names. A file in it is seen in any case, but not every start should write there.
    if (outcome.another && !native) outcome = withMarks(add,steps,marked => run(now.image,now.pid,marked));
    const {said,problem,moved:changed} = outcome;
    const numbered = steps.map((step,i) => ({...step,i})), ended = (what: "there" | "gone" | "undone", i: number) => said(what,i).length > 0;
    const taken = (target: string) => numbered.filter(s => s.target === target && /[-=]/.test(s.how)).every(s => ended("gone",s.i));
    const after: Saved = {
        folders:[...before.folders.filter(b => !gone.includes(b.target) || !taken(b.target)),
            ...add.flatMap(({proof:_proof,...rest}): Recorded[] => {
                const step = numbered.find(s => s.host !== undefined && s.target === rest.target)!;
                return ended("there",step.i) ? [{...rest,mount:said("tree",step.i)[0]}] : [];
            })],
        unsure:problem === undefined ? [] : [...unsure.filter(u => !taken(u.target)),
            ...numbered.flatMap(s => s.host !== undefined && !ended("there",s.i) && !ended("undone",s.i) ? [{target:s.target,mount:said("tree",s.i)[0]}] : [])],
        held:[...before.held,...numbered.flatMap(s => said("held",s.i).map(mount => ({target:s.target,mount})))],
    };
    // Keeps the order in which they were asked for.
    after.folders.sort((a,b) => wanted.findIndex(w => w.target === a.target) - wanted.findIndex(w => w.target === b.target));
    record(id,now.started,after);
    if (changed) throw new FolderAttachError("its place was changed inside the container. Stop the container, then nothing of it can reach the folder",before.folders.find(b => b.target === changed)?.host,true);
    if (outcome.another && !native) throw new FolderAttachError("the container engine does not see it, or another folder is in its place now. "
        + "Share the folder with the engine, then try again. Colima: colima start --mount <folder>:w. Docker Desktop: Settings > Resources > File sharing",add.length === 1 ? add[0].host : undefined);
    if (problem !== undefined) throw new FolderAttachError(problem,add.length === 1 ? add[0].host : undefined);
    for (const {host,proof} of add) assertBindMountSourceIdentity(host,proof);
    if (withdrawn !== undefined && after.held.some(h => h.target === withdrawn)) throw new FolderInUseError();
}

/** Runs this while a file of CCC with a random name is in each folder to attach. */
function withMarks(add: readonly {target: string; proof: ReturnType<typeof captureBindMountSourceIdentity>}[], steps: readonly Step[], use: (steps: Step[]) => Outcome): Outcome {
    const made: {root: string; name: string}[] = [];
    try {
        return use(steps.map(step => {
            const proof = step.host === undefined ? undefined : add.find(f => f.target === step.target)?.proof;
            if (!proof) return step;
            const name = mountMarkerName();
            let how = name;
            if (!lstatSync(proof.realpath).isDirectory()) how = "p";
            else try {
                createBelow(proof.realpath,name,"",{mode:0o600});
                made.push({root:proof.realpath,name});
            } catch (error) { how = (error as NodeJS.ErrnoException).code === "EROFS" ? "r" : "p"; }
            return {...step,mount:step.mount!.replace(/^\S+/,how)};
        }));
    } finally {
        for (const {root,name} of made) try { removeBelow(root,name); } catch { /* The folder is gone meanwhile. */ }
    }
}

/** Changes what stands in a running container and leaves the rest as it is. `withdrawn`: see `attachFolders`. */
export function changeAttached(id: string, next: (before: AttachedFolder[]) => AttachedFolder[], withdrawn?: string): void {
    const now = look(id);
    if (!now) throw new FolderAttachError("the container is not running");
    const before = recorded(id,now.started);
    // The others that stood there would be taken away with nobody to bring them back.
    if (before.damaged) throw new FolderAttachError("CCC cannot read what it attached to this container. Stop the container and start it again",undefined,withdrawn !== undefined);
    const had = before.folders.map(({identity:_identity,mount:_mount,...folder}): AttachedFolder => folder);
    // One that is named anew is looked at again: another folder can be at its path since.
    change(id,now,next(had),before,f => had.includes(f),withdrawn);
}

/** Whether CCC attached anything to this container at any time. */
export const attachedBefore = (id: string) => existsSync(recordFile(id));

/** Whether these places are attached now, each with the folder that is on the computer today: another one can be at the same path since.
 *  Only their folders are looked at, because another one can be on a slow disk. A container that somebody else restarted has none of them. Undefined: Docker did not answer. */
export function hasFolders(id: string, targets: readonly string[]): boolean | undefined {
    try {
        const now = look(id);
        if (!now) return false;
        const known = new Set(recorded(id,now.started).folders.filter(r => targets.includes(r.target) && isThere(r)).map(r => r.target));
        if (!targets.every(target => known.has(target))) return false;
        const mounted = mountsOf(id);
        return mounted && targets.every(target => mounted.has(target));
    } catch { return undefined; }
}

function isThere({host,identity}: Recorded) {
    try { return bindMountSourceIdentityDigest(captureBindMountSourceIdentity(host)) === identity; } catch { return false; }
}

/** Forgets containers that are gone. */
export function forgetAttached(exists: (id: string) => boolean) {
    let names: string[];
    try { names = readdirSync(join(runDir(),"attached")); } catch { return; }
    for (const name of names) if (!exists(name.replace(/\.json$/,""))) rmSync(join(runDir(),"attached",name),{force:true});
}
