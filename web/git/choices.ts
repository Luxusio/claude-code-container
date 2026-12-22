/** What the user can turn to apart from the rest. `folder`: everything in the panel. `session`: the conversation. `commit`: what is
 *  looked at or looked up in the history. `graph`: the history that is drawn. `file`: the lines. `draft`: the message of a commit. */
type Subject = "folder" | "session" | "commit" | "graph" | "file" | "draft";
/** Tells whether the user still looks at what was chosen then. */
export type Choice = () => boolean;

/** The one place that knows what is chosen now. Every change gives it a new identity, also if the same thing is chosen again.
 *  A reading and its notice keep the choice they were made for, and both are dropped as soon as it is not the present one. */
export class Choices {
    private readonly ids = new Map<Subject,number>();
    constructor(private readonly changed: () => void) {}
    private id(subject: Subject) { return this.ids.get(subject) ?? 0; }
    now(subject: Subject): Choice {
        const folder = this.id("folder"), own = this.id(subject);
        return () => folder === this.id("folder") && own === this.id(subject);
    }
    change(subject: Subject): Choice {
        this.ids.set(subject,this.id(subject) + 1);
        this.changed();
        return this.now(subject);
    }
}
