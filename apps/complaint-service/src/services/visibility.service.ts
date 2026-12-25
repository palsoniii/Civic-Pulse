import type { Viewer } from "@civicpulse/shared-middleware";

interface Identified {
    reporterId: string;
    history?: Array<{ changedBy: string }>;
}

export function canSeeIdentities(reporterId: string, viewer: Viewer): boolean {
    return viewer.isAdmin || reporterId === viewer.id;
}

export function hideChangedBy<T extends { changedBy: string }>(history: T[]): Array<Omit<T, "changedBy">> {
    return history.map(({ changedBy: _changedBy, ...entry }) => entry);
}

/**
 * Removes who reported and who handled a complaint, unless the viewer owns it or is an admin.
 * Apply it to every response, after the cache: cached entries are shared between viewers.
 */
export function forViewer<T extends Identified>(complaint: T, viewer: Viewer) {
    if (canSeeIdentities(complaint.reporterId, viewer)) return complaint;
    const { reporterId: _reporterId, history, ...rest } = complaint;
    return { ...rest, ...(history ? { history: hideChangedBy(history) } : {}) };
}
