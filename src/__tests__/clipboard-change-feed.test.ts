import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClipboardChangeFeed } from "../clipboard/application/change-feed.js";

function feed(readMarker: () => Promise<string | null>) {
    return createClipboardChangeFeed({
        readMarker,
        schedule(ms, action) {
            const timer = setTimeout(action, ms);
            return () => clearTimeout(timer);
        },
    });
}

describe("clipboard change feed", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it("shares a single marker probe, caps listeners and frees disconnected slots", async () => {
        const marker = vi.fn(async () => "3");
        const changes = feed(marker);
        const notified = vi.fn();
        const disconnected = vi.fn();
        const release = changes.wait("3", disconnected);
        for (let n = 0; n < 63; n++) changes.wait("3", notified);
        const overflow = vi.fn();
        changes.wait("3", overflow);
        expect(overflow).toHaveBeenCalledWith("busy");
        release();
        changes.wait("3", notified);
        await vi.advanceTimersByTimeAsync(0);
        expect(marker).toHaveBeenCalledTimes(1);
        expect(notified).not.toHaveBeenCalled();
        marker.mockResolvedValue("4");
        await vi.advanceTimersByTimeAsync(25);
        expect(marker).toHaveBeenCalledTimes(2);
        expect(disconnected).not.toHaveBeenCalled();
        expect(notified).toHaveBeenCalledTimes(64);
        expect(notified).toHaveBeenCalledWith("changed");
        expect(vi.getTimerCount()).toBe(0);
    });

    it("never treats an unavailable marker as an empty clipboard", async () => {
        const marker = vi.fn(async (): Promise<string | null> => null)
            .mockRejectedValueOnce(new Error("native helper stopped"));
        const changes = feed(marker);
        const result = vi.fn();
        for (let n = 0; n < 2; n++) {
            changes.wait("1", result);
            await vi.advanceTimersByTimeAsync(0);
            expect(result).toHaveBeenNthCalledWith(n + 1, "unavailable");
        }
        expect(vi.getTimerCount()).toBe(0);
    });

    it("expires pending waits and ignores a late probe after retirement", async () => {
        let finish!: (marker: string) => void;
        const marker = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
        const changes = feed(marker);
        const result = vi.fn();
        changes.wait("1", result);
        await vi.advanceTimersByTimeAsync(350);
        expect(result).toHaveBeenNthCalledWith(1, "unchanged");
        changes.wait("1", result);
        changes.close();
        changes.wait("1", result);
        expect(result).toHaveBeenNthCalledWith(2, "unavailable");
        expect(result).toHaveBeenNthCalledWith(3, "unavailable");
        finish("2");
        await vi.runAllTimersAsync();
        expect(result).toHaveBeenCalledTimes(3);
        expect(marker).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    });
});
