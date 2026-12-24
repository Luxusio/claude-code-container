import { writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const firstLine = text => String(text ?? "").split("\n")[0].slice(0, 300);

/** Vitest reporter for what the JSON report leaves out: unhandled errors and workers that died. Writes to `--outputFile.outside`. */
export default class OutsideErrors {
    onInit(vitest) {
        this.path = vitest.config.outputFile.outside;
    }

    onTestRunEnd(_files, errors) {
        writeFileSync(this.path, JSON.stringify(errors.map(error => ({
            file: error.VITEST_TEST_PATH,
            test: error.VITEST_TEST_NAME,
            message: `${error.type ?? "Error"}: ${error.message}`,
        }))));
    }
}

/** What one part of the regression found. `report` and `outside` are the two files above, undefined where Vitest wrote none. */
export function readPart({ root, files, report, outside, ending, failed, log }) {
    const total = { passed: 0, failed: 0, skipped: 0 };
    const problems = [];
    const skipped = [];
    // Vitest writes names with "/" on Windows too.
    for (const file of files) {
        const result = report?.testResults.find(entry => resolve(entry.name) === join(root, file));
        if (!result || (result.assertionResults.length === 0 && result.status !== "failed")) {
            problems.push(`${file}\n    no result: ${ending}`);
            continue;
        }
        const withStatus = (...wanted) => result.assertionResults.filter(test => wanted.includes(test.status));
        const failures = withStatus("failed");
        // A test that is left out on purpose is "skipped" or "todo". "pending" began or waited and never ended.
        const unfinished = withStatus("pending");
        const left = withStatus("skipped", "todo", "disabled");
        total.passed += withStatus("passed").length;
        total.failed += failures.length + unfinished.length;
        total.skipped += left.length;
        if (left.length > 0) skipped.push(`${file}: ${left.length} of ${result.assertionResults.length}`, ...left.map(test => `    ${test.fullName}`));
        for (const test of failures) problems.push(`${file}\n    ${test.fullName}\n    ${firstLine(test.failureMessages[0])}`);
        for (const test of unfinished) problems.push(`${file}\n    ${test.fullName}\n    did not finish`);
        if (failures.length === 0 && result.status === "failed") problems.push(`${file}\n    ${firstLine(result.message)}`);
    }
    for (const error of outside ?? []) {
        const place = error.file ? relative(root, error.file) : "outside of every test";
        problems.push([place, ...(error.test ? [error.test] : []), firstLine(error.message)].join("\n    "));
    }
    if (problems.length === 0 && failed) problems.push(`${ending}, but no test failed: see ${log}`);
    return { total, problems, skipped };
}
