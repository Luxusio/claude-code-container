/** What a failure means for the user.
 *  `input`: they can fix what they entered or chose. `state`: valid, but not now.
 *  `outside`: Docker, Git, network, account, provider or disk refuses or does not answer.
 *  `unsure`: it may have taken effect. `defect`: CCC broke its own rules. */
export type Kind = "input" | "state" | "outside" | "unsure" | "defect";

/** The kind of every code. A test fails for a code of the source that is missing here, and for one that nobody uses. */
export const codes = {
    input:["address-other","address-taken","base-ambiguous","base-missing","branch-exists","branch-invalid","code","contribution-refused","default-missing","delivery-missing",
        "answered","attachment-large","attachment-unreadable","different-repository","duplicate","file-binary","file-large","file-link","file-outside","file-refused","folder-invalid","folder-outside","folder-unreadable",
            "folder-connected","folder-deep","folder-file","folder-taken","folder-too-wide",
        "id-changed","image-large","image-type","image-unreadable","incompatible","input","invalid","is-command","invalid-name","manifest-invalid","name-invalid","name-taken","no-remote","not-allowed",
        "computer-itself","pair-code","pair-busy","output","outside","package-invalid","package-too-large","package-unsafe","replay","repository-invalid","request-large","setting-invalid","too-large","tool-file-broken","tool-file-missing",
        "unauthorized","unknown-account","unknown-checkout","unknown-profile","unknown-project","unknown-repository","unsupported",
            "upload-incomplete","url-invalid"],
    state:["aborted","account-unidentified","agents-unavailable","archived","beginning","branch-in-use","busy","cancelled","changed","changing","confirm",
        "conflict","conflicts",
        "container","container-restart","container-unverified","conversation-account","conversation-gone","conversation-open","conversation-unknown","dirty","disabled","diverged","elsewhere","ended",
        "environment-not-ready","environment-running","exists","exited","plugin-missing","plugin-replaced","plugin-stopped",
        "fetch-first","file-missing","file-readonly","file-shared","file-unreadable","files-changed","filter-local","folder-in-use","folder-in-way",
        "folder-missing","folder-readonly","folder-replaced","folder-untrusted","gone","held","here","hidden","history-full","home-untrusted","hooks","in-use","inbox-full","input-order",
        "integrity","last-folder","limit","files-open","links-broken","locked","lost-commits","main","merge-commit","missing","moved","nested","no-amend",
            "no-author",
        "android-acceleration","browser-name-taken","android-image-missing","android-missing","phone-barred","phone-busy","phone-known","phone-missing","phone-old","phone-refused","phone-unsupported","windows-missing","no-agent","no-branch","no-channel","no-commit","no-display","no-match","no-operation","no-shared","no-target","not-a-repository","not-configured","not-connected",
            "not-found","not-linked","not-ours",
        "not-owner","not-permitted","not-protected","nothing","nothing-staged","older-server","only-there","door-closed","operation","options","other-account","others-staged","overlap",
        "overwrites","owner-absent","owner-incompatible","page-missing","page-other","permission-review","place-unknown","project-needed","remains","replace-needed",
            "repository-empty","request-used","restart-needed","root-commit",
        "review-needed","running","same","sessions","several-addresses","source-missing","staged","stale-lease","state-newer","step-missing",
            "stopped","submodule","submodule-work",
        "target-folder","unavailable","unfinished","unknown-copy","unknown-provider","unknown-session","trust-needed","unpushed","untrusted","up-to-date","used-elsewhere",
            "whole-file","window-open"],
    outside:["abort-failed","account-changed","account-limit","account-login",
        "activation-failed","activation-timeout","archive-refused","branch-failed","browser-missing","browser-start",
        "cancel-ignored","commit-failed","computer-away","computer-refused","crashed","disk",
        "engine-missing","engine-unavailable","engine-unsupported","engine-forbidden","engine-context-missing","engine-remote","engine-colima","environment-unknown",
            "events-dropped","plugin-error","failed","fetch-failed","flood","folder-away","folder-not-attached","folder-not-shown","git-failed",
            "git-missing",
        "git-refused","git-slow","hang","host-unknown","attachment-undelivered","image-undelivered","job-failed","limited","links-not-saved","login","login-required","messages-unreadable","not-readable",
            "not-recreated","not-saved",
        "not-responding","offline","owner-library-missing","owner-not-started","owner-unresponsive","permission-denied","prepare-failed","protocol","provider-failed","push-refused","redirected","refused",
        "remote-unreachable","resolve-failed","runtime-missing","stage-failed","stash-failed","stash-partial","state-unreadable","switch-refused","tag-failed",
            "terminals-exhausted","time-limit","timeout",
        "undelivered","unknown-operation","unreachable","unstage-failed","worktree-failed"],
    unsure:["closing","interrupted","raced","uncertain","unconfirmed","unknown-state"],
    defect:["bad-request","internal"],
} as const satisfies Record<Kind, readonly string[]>;
export type Code = typeof codes[Kind][number];

const table = new Map<string,Kind>(Object.entries(codes).flatMap(([kind,list]) => list.map(code => [code,kind as Kind] as const)));
/** Undefined for a code that nobody listed, such as one of a plugin. */
export const kindOf = (code: string): Kind | undefined => table.get(code);
