# Shared Codex command facts

Derived from the existing [clipboard attachment requirement](../common/REQ__clipboard-image-bridge.md)
and [local resume policy](GUIDE__codex-resume.md): command classification must
agree across CCC's existing domain consumers without widening launch eligibility. Native resume passthrough is governed by
[history nonmutation](REQ__codex-history-nonmutation.md).

Keep the repository's ordered Codex subcommands and value-bearing options in the
existing pure tool registry. Expose narrow internal classification predicates;
do not expose a mutable shared collection. Each default catalog receives its own
subcommand array. Mutating one catalog must not change another or canonical facts.

Clipboard attachment excludes all existing canonical subcommands, including
`e`, `a`, `plugin`, `remote-control`, `update` and `exec-server`, before image read,
directory creation or file write. A preceding option's value is not a command.
`--local-provider ollama` keeps its adjacent value; an eligible interactive image
is inserted before the actual prompt, or with the existing default prompt.
Preserve explicit-image exclusion and caller arguments.

Launch shares the value-option facts while retaining its current boolean,
configuration, profile and administrative/remote/unknown-command policies.
Resume arguments now pass directly to native Codex. There is no CCC resume
eligibility selector or generated repair bundle. Retain command classification
for explicit administrative invocations so normal forwarding never adds chat
flags, clipboard images or daemon initialization to them.

Keep the existing tool registry, launch and clipboard domain owners. This
requirement does not authorize conversation migration or metadata restoration.

Verify the six administrative exclusions without clipboard effects, value
adjacency and interactive attachment, fresh catalog independence, unchanged launch
policy and native resume passthrough. Use the existing five behavior/distribution
owners plus affected public consumers, actual strict inclusion, current compiled
and relocated artifacts. Do not add source-shape or frozen-implementation
comparison tests. Native clipboard, CODEX_HOME migration and upstream Codex service
behavior are separate acceptance work.
