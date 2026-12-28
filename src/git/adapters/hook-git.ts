import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { quoted } from "./hooks.js";

/** A folder that stands for `base`. `open`: the folders in it, from there, whose files a hook may give a new content. */
export interface Stand { root: string; base: string; open: string[] }

/**
 * The `git` that a hook finds first. It works in the real folder in the place of the one in the tree (hook-tree.ts), so that nothing
 * that it does is lost. Before that it takes along what the hook has written on the way up from its own folder, because Git reads
 * those files in the real place. It removes nothing: what a hook has deleted there goes at the end (`keep`), also a file that was
 * taken along and is named in `carried`.
 */
export function gitFor(place: string, stands: Stand[]) {
    const bin = join(place,"bin");
    mkdirSync(bin,{mode:0o700});
    const all = stands.map(({root,base,open}) => ({at:quoted(realpathSync(root)),to:quoted(base === "/" ? "" : base),ways:open.map(way => quoted(way ? way + "/" : "")).join(" ")}));
    const moved = (value: string) => all.map(({at,to}) => `${at}|${at}/*) ${value}=${to}\${${value}#${at}};;`).join(" ");
    const path = join(bin,"git");
    writeFileSync(path,`#!/bin/sh
# Git of CCC for a hook: it works in the real folder.
carry() {
    at=$1 to=$2; shift 2
    for way do
        for from in "$at/$way"* "$at/$way".[!.]*; do
            name=\${from#"$at/"}
            if [ "$name" = .git ] || [ -L "$from" ]; then continue
            elif [ -f "$from" ] && [ -f "$to/$name" ]; then cat "$from" > "$to/$name" && ln -sf "$to/$name" "$from"
            elif [ -e "$from" ] && [ ! -e "$to/$name" ]; then mv "$from" "$to/$name" && ln -s "$to/$name" "$from" && printf '%s\\n' "$name" >> "$at/../carried"
            fi
        done
    done
}
real= rest=$PATH:
while [ -n "$rest" ]; do
    folder=\${rest%%:*} rest=\${rest#*:}
    if [ "$folder" != ${quoted(bin)} ] && [ -f "$folder/git" ] && [ -x "$folder/git" ]; then real=$folder/git; break; fi
done
if [ -z "$real" ]; then echo "git: not found" >&2; exit 127; fi
{
${all.map(({at,to,ways}) => `carry ${at} ${to} ${ways}`).join("\n")}
} 2>/dev/null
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
