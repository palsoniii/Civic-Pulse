import { createLogger, signServiceToken, traceHeaders } from "@civicpulse/shared-middleware";
import { env } from "../config/env";

const logger = createLogger("complaint-service:photos");

interface Photo {
    mediaUrl: string;
    thumbnailUrl: string | null;
}

/**
 * Replaces the stored object keys with short-lived links. Apply it after the cache, because links expire.
 * Without media-service the complaint is still shown, only without photos.
 */
export async function withPhotoLinks<T extends { mediaRefs: Photo[] }>(complaint: T): Promise<T> {
    if (complaint.mediaRefs.length === 0) return complaint;
    const keys = complaint.mediaRefs.flatMap(({ mediaUrl, thumbnailUrl }) => (thumbnailUrl ? [mediaUrl, thumbnailUrl] : [mediaUrl]));
    let links: Record<string, string> = {};
    try {
        const res = await fetch(`${env.MEDIA_SERVICE_URL}/api/v1/media/links`, {
            method: "POST",
            headers: {
                ...traceHeaders(), "content-type": "application/json", "x-internal-service": signServiceToken("complaint-service"),
            },
            body: JSON.stringify({ keys }),
            signal: AbortSignal.timeout(2000),
        });
        if (!res.ok) throw new Error(`media-service answered ${res.status}`);
        ({ links } = (await res.json()) as { links: Record<string, string> });
    } catch (err) {
        logger.warn("photo_links_unavailable", { err: String(err) });
    }
    const mediaRefs = complaint.mediaRefs
        .filter((ref) => links[ref.mediaUrl])
        .map((ref) => ({ ...ref, mediaUrl: links[ref.mediaUrl], thumbnailUrl: links[ref.thumbnailUrl ?? ""] ?? null }));
    return { ...complaint, mediaRefs };
}
