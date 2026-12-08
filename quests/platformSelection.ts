/*
 * Questcord, a Vencord plugin that automates Discord Quests
 * Copyright (c) 2026 zpt0
 */

import { selectTaskPlatform, QuestsStore, getWebpackModules } from "../core/stores";
import { debugLog } from "../core/state";
import type { Quest } from "../core/types";
import { getTaskConfig } from "../core/types";
import { createScopedLogger } from "../foundation/core/logging";

const log = createScopedLogger("quests/platformSelection");

export function isDesktopPlatformSelectable(quest: Quest): boolean {
    const cfg = getTaskConfig(quest);
    const tasks = cfg?.tasks ? Object.keys(cfg.tasks) : [];
    return tasks.includes("PLAY_ON_DESKTOP");
}

function getSelectedPlatform(questId: string): unknown {
    try {
        const store: any = QuestsStore as any;
        return (
            store?.selectedTaskPlatform?.(questId) ??
            store?.getSelectedTaskPlatform?.(questId) ??
            null
        );
    } catch {
        return null;
    }
}

function isDesktopValue(value: unknown): boolean {
    return value === "DESKTOP" || value === 0 || value === "SELECTED_PLATFORM_TYPE_DESKTOP";
}

function alreadyDesktop(value: unknown): boolean {
    if (isDesktopValue(value)) return true;
    if (value && typeof value === "object") {
        const v =
            (value as any).platform ??
            (value as any).type ??
            (value as any).value ??
            (value as any).selectedPlatform;
        return isDesktopValue(v);
    }
    return false;
}

function isExplicitNonDesktop(value: unknown): boolean {
    if (value == null) return false;
    if (typeof value === "string") return value !== "" && !isDesktopValue(value);
    if (typeof value === "number") return value !== 0;
    if (value && typeof value === "object") {
        const v =
            (value as any).platform ??
            (value as any).type ??
            (value as any).value ??
            (value as any).selectedPlatform;
        if (v == null || v === "") return false;
        return !isDesktopValue(v);
    }
    return false;
}

let cachedAction: ((...args: any[]) => any) | null | undefined;

function findSelectPlatformAction(): ((...args: any[]) => any) | null | undefined {
    if (cachedAction !== undefined) return cachedAction;
    cachedAction = null;
    try {
        const modules = getWebpackModules();
        for (const mod of modules as any[]) {
            const exp = mod?.exports;
            if (!exp) continue;
            const candidates = [exp, exp.default, ...Object.values(exp)];
            for (const c of candidates) {
                if (!c || (typeof c !== "object" && typeof c !== "function")) continue;
                const fn = (c as any).selectTaskPlatform;
                if (typeof fn !== "function") continue;
                if (typeof (c as any).getQuest === "function") continue;
                cachedAction = fn.bind(c);
                log.info("Found selectTaskPlatform action creator");
                return cachedAction;
            }
        }
        log.warn("selectTaskPlatform action creator not found by scan");
    } catch (e) {
        debugLog("selectTaskPlatform action scan failed:", e);
    }
    return null;
}

function trySelect(quest: Quest): void {
    const questId = quest.id;

    // use real action/store methods only; guessed flux payloads can crash discord's quest ui.
    const candidates: Array<{ fn: (...args: any[]) => any; name: string }> = [];

    try {
        const fn: any = selectTaskPlatform as any;
        if (typeof fn === "function") candidates.push({ fn, name: "lazy" });
    } catch {}

    const scanned = findSelectPlatformAction();
    if (scanned) candidates.push({ fn: scanned, name: "scanned" });

    const platformArgs = ["DESKTOP", "SELECTED_PLATFORM_TYPE_DESKTOP"] as const;
    for (const { fn } of candidates) {
        for (const platform of platformArgs) {
            try {
                fn(questId, platform);
            } catch {}
            try {
                fn({ questId, platform });
            } catch {}
            try {
                fn({ questId, platformType: platform });
            } catch {}
        }
    }

    try {
        const store: any = QuestsStore as any;
        const m = store?.selectTaskPlatform;
        if (typeof m === "function") {
            for (const platform of platformArgs) {
                try {
                    m.call(store, questId, platform);
                } catch {}
            }
        }
    } catch (e) {
        debugLog(`QuestsStore.selectTaskPlatform failed:`, e);
    }
}

export async function ensureDesktopTaskPlatform(quest: Quest): Promise<boolean> {
    if (!isDesktopPlatformSelectable(quest)) return true;

    const current = getSelectedPlatform(quest.id);
    if (alreadyDesktop(current)) return true;

    log.info(`Selecting DESKTOP platform for quest ${quest.id} (was ${String(current)})`);

    for (let attempt = 0; attempt < 4; attempt++) {
        trySelect(quest);
        await new Promise((r) => setTimeout(r, 120 + attempt * 120));
        const after = getSelectedPlatform(quest.id);
        if (alreadyDesktop(after)) {
            log.info(`Desktop platform selected for quest ${quest.id}`);
            return true;
        }
        if (!isExplicitNonDesktop(after)) {
            debugLog(
                `Desktop platform selection not observable for ${quest.id} (now ${String(after)}); proceeding`
            );
            return true;
        }
    }

    const after = getSelectedPlatform(quest.id);
    if (alreadyDesktop(after) || !isExplicitNonDesktop(after)) return true;
    log.warn(`Desktop platform selection not confirmed for ${quest.id} (now ${String(after)})`);
    return false;
}
