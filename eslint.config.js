import pluginN from "eslint-plugin-n";
import tseslint from "typescript-eslint";

const node = { version: "^24.15.0 || >=26.0.0" };
const starts = ":matches(CallExpression[callee.name=/spawn|exec|run/i], CallExpression[callee.property.name=/spawn|exec|run/i])";
const startsGit = {
    selector: ["value", "quasis.0.value.raw"].map(text => starts + "[arguments.0." + text + "=/^git(\\.exe)?( |$)/]").join(", "),
    message: "Start Git through src/git/adapters/process.ts.",
};

export default tseslint.config(
    { ignores: ["src/__tests__/**"] },
    {
        files: ["src/**/*.ts", "packages/*/src/**/*.ts"],
        extends: [tseslint.configs.base],
        plugins: { n: pluginN },
        // The names come from Node, not from the browser library that TypeScript adds by itself.
        languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname, lib: ["es2022"] } },
        rules: {
            "@typescript-eslint/no-floating-promises": "error",
            "n/no-unsupported-features/node-builtins": ["error", node],
        },
    },
    {
        files: ["packages/device-lab/providers/**/*.mjs", "device-lab-mcp/{server.mjs,src/**/*.mjs,scripts/**/*.mjs}", "scripts/install.js", "scripts/install/**/*.mjs"],
        extends: [tseslint.configs.base],
        plugins: { n: pluginN },
        languageOptions: { parserOptions: { project: "tsconfig.lint.json", tsconfigRootDir: import.meta.dirname, lib: ["es2022"] } },
        rules: {
            "@typescript-eslint/no-floating-promises": "error",
            "n/no-unsupported-features/node-builtins": ["error", node],
            "no-restricted-syntax": ["error", startsGit],
        },
    },
    {
        files: ["desktop/src/**/*.ts"],
        extends: [tseslint.configs.base],
        plugins: { n: pluginN },
        languageOptions: { parserOptions: { project: "desktop/tsconfig.json", tsconfigRootDir: import.meta.dirname, lib: ["es2022"] } },
        rules: {
            "@typescript-eslint/no-floating-promises": "error",
            "n/no-unsupported-features/node-builtins": ["error", node],
            "no-restricted-syntax": ["error", startsGit],
        },
    },
    {
        // That file knows what each command of Git may see. src/worktree.ts belongs to the ccc command and is older.
        files: ["src/**/*.ts", "packages/*/src/**/*.ts"],
        ignores: ["src/git/adapters/process.ts", "src/worktree.ts"],
        rules: { "no-restricted-syntax": ["error", startsGit] },
    },
    {
        // Several codes leave it open whether something was done. The kind of the error covers all of them.
        // A later entry replaces the rule, so the one about Git is repeated.
        files: ["src/server/**/*.ts", "src/system/**/*.ts"],
        rules: {
            "no-restricted-syntax": ["error", startsGit, ...["BinaryExpression > Literal", "SwitchCase > Literal"].map(place => ({
                selector: place + "[value='unconfirmed']",
                message: 'Read the kind of the error: kind === "unsure".',
            }))],
        },
    },
    {
        files: ["web/**/*.ts"],
        extends: [tseslint.configs.base],
        languageOptions: { parserOptions: { project: "web/tsconfig.json", tsconfigRootDir: import.meta.dirname } },
        rules: {
            "@typescript-eslint/no-floating-promises": "error",
            "no-control-regex": "error",
        },
    },
    {
        // Sessions use terminals, never the other way round.
        files: ["web/terminal/**/*.ts"],
        rules: {
            "no-restricted-imports": ["error", { patterns: [{ group: ["**/sessions/*"], message: "web/terminal is the lower level." }] }],
        },
    },
);
