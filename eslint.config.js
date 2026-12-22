import pluginN from "eslint-plugin-n";
import tseslint from "typescript-eslint";

export default tseslint.config(
    { ignores: ["src/__tests__/**"] },
    {
        files: ["src/**/*.ts", "packages/*/src/**/*.ts"],
        extends: [tseslint.configs.base],
        plugins: { n: pluginN },
        rules: {
            "n/no-unsupported-features/node-builtins": [
                "error",
                { version: ">=20.19.0" },
            ],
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
