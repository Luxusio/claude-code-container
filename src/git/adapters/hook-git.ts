import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { quoted } from "./hooks.js";

/** A folder that stands for `base`. */
export interface Stand { root: string; base: string }

/**
 * The `git` that a hook finds first. It works in the real folder in the place of the one in the tree (hook-tree.ts), so that nothing
 * that it does is lost. It moves no file: what a hook has replaced on the way up from its own folder is put into the real place
 * once Git has ended (`keep`), because only then nobody else works on these files.
 */
export function gitFor(place: string, stands: Stand[]) {
    const bin = join(place,"bin");
    mkdirSync(bin,{mode:0o700});
    const all = stands.map(({root,base}) => ({at:quoted(realpathSync(root)),to:quoted(base === "/" ? "" : base)}));
    const moved = (value: string) => all.map(({at,to}) => `${at}|${at}/*) ${value}=${to}\${${value}#${at}};;`).join(" ");
    const path = join(bin,"git");
    writeFileSync(path,`#!/bin/sh
# Git of CCC for a hook: it works in the real folder.
real= rest=$PATH:
while [ -n "$rest" ]; do
    folder=\${rest%%:*} rest=\${rest#*:}
    if [ "$folder" != ${quoted(bin)} ] && [ -f "$folder/git" ] && [ -x "$folder/git" ]; then real=$folder/git; break; fi
done
if [ -z "$real" ]; then echo "git: not found" >&2; exit 127; fi
here=$(pwd -P)
case $here in ${moved("here")} esac
if [ "$here" != "$(pwd -P)" ]; then cd "\${here:-/}" || exit 1; fi
case $GIT_DIR in ${moved("GIT_DIR")} esac
case $GIT_WORK_TREE in ${moved("GIT_WORK_TREE")} esac
for arg do
    shift
    start=
    case $arg in --*=/*) start=\${arg%%=*}= arg=\${arg#*=};; esac
    case $arg in ${moved("arg")} esac
    set -- "$@" "$start$arg"
done
exec "$real" "$@"
`,{mode:0o700});
    // The mask of this process may have taken the right to run it.
    chmodSync(path,0o700);
    return bin;
}
