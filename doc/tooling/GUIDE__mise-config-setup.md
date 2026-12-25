# Project mise configuration setup

`createMiseConfigSetup` owns the existing project setup decisions. The public CLI `ensureMiseConfig(projectPath): Promise<void>` delegates through required ports; index.ts keeps native paths, file operations, prompt decoding, and exact messages. The scanner and hint implementations are reused.

Detection is code: `detectMiseTools` turns the version hints into tools, adds the default version of a tool that only a project file shows, and `formatMiseConfig` writes them. Project files are untrusted and can hold secrets, so their text is never given to a model, a command line or the terminal. mise runs templates in its config, so only plain versions of the listed tools pass.

Existing `mise.toml` or `.mise.toml` returns before preferences/scanning. A remembered project skip returns before scanning. No version files means no prompt or remembered preference. An accepted prompt performs a fresh second scan: do not reuse the pre-prompt files, because the project can change while waiting. If detection finds no tool, write the existing default bytes. A thrown detection/write error stops setup unchanged. A generated file remains intact.

The CLI maps only empty/y/yes answers to creation and n/no to remembered skipping. Other answers skip once. Preference writing and its success message retain their existing narrow catch and warning; other failures propagate. Ports carry the finite choice and events, not terminal strings or arbitrary command plans. Required file/detection/report effects complete synchronously; only confirmation is asynchronous. Public CLI behavior, skip-marker identity, and prompt text/options stay unchanged.

This is an internal boundary change. It adds no UI, provider, fallback policy, install or authentication flow. Existing mise-prompt tests cover native composition and focused application tests cover decisions/failure boundaries. The [version scanning guide](GUIDE__version-file-scanning.md) remains authoritative for scanner behavior. Development checks are separate from formal review, native platform acceptance and delivery.
