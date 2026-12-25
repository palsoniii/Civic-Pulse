import {
    CreateBucketCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    PutBucketCorsCommand,
    PutObjectCommand,
    S3Client,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../config/env";

export const MAX_BYTES = 10 * 1024 * 1024;
const UPLOAD_LINK_SECONDS = 10 * 60;
const PHOTO_LINK_SECONDS = 15 * 60;
/** Links made in the same five minutes are equal, so browsers can cache the photo. They last at least ten. */
const LINK_WINDOW_MS = 5 * 60_000;

const Bucket = env.S3_BUCKET;
const client = (endpoint: string): S3Client =>
    new S3Client({
        endpoint,
        region: env.S3_REGION,
        forcePathStyle: true,
        credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
        // The newer checksum headers are missing from many S3-compatible services
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
        // The event is retried as a whole. Short, so that a stopping worker can finish
        maxAttempts: 1,
        requestHandler: { connectionTimeout: 2000, socketTimeout: 5000 },
    });
const storage = client(env.S3_ENDPOINT);
const publicStorage = client(env.S3_PUBLIC_URL);

/** The original is never given out: it can hold a GPS position. */
export const originalKey = (id: string): string => `originals/${id}`;
export const photoKey = (id: string): string => `photos/${id}.webp`;
export const thumbnailKey = (id: string): string => `photos/${id}-small.webp`;
const PHOTO_KEY = /^photos\/[0-9a-f-]{36}(-small)?\.webp$/;

/** A form the browser can post one file with. Storage itself checks key, type and size. */
export async function uploadForm(id: string, contentType: string): Promise<{ url: string; fields: Record<string, string> }> {
    return createPresignedPost(publicStorage, {
        Bucket,
        Key: originalKey(id),
        Expires: UPLOAD_LINK_SECONDS,
        Conditions: [["content-length-range", 1, MAX_BYTES]],
        Fields: { "Content-Type": contentType },
    });
}

/** Short-lived links by key. Keys that are not a finished photo are left out. */
export async function photoLinks(keys: string[]): Promise<Record<string, string>> {
    const signingDate = new Date(Math.floor(Date.now() / LINK_WINDOW_MS) * LINK_WINDOW_MS);
    const links = keys.filter((key) => PHOTO_KEY.test(key)).map(async (Key) => [
        Key,
        await getSignedUrl(publicStorage, new GetObjectCommand({ Bucket, Key }), { expiresIn: PHOTO_LINK_SECONDS, signingDate }),
    ]);
    return Object.fromEntries(await Promise.all(links)) as Record<string, string>;
}

/** Null when nothing was uploaded. */
export async function readOriginal(id: string): Promise<Uint8Array | null> {
    try {
        const { Body } = await storage.send(new GetObjectCommand({ Bucket, Key: originalKey(id) }));
        return (await Body?.transformToByteArray()) ?? null;
    } catch (err) {
        if (err instanceof Error && err.name === "NoSuchKey") return null;
        throw err;
    }
}

export async function savePhoto(Key: string, Body: Buffer): Promise<void> {
    await storage.send(new PutObjectCommand({
        Bucket, Key, Body, ContentType: "image/webp", CacheControl: "private, max-age=900",
    }));
}

/** Succeeds when the object is already gone. */
export async function remove(...keys: string[]): Promise<void> {
    await Promise.all(keys.map((Key) => storage.send(new DeleteObjectCommand({ Bucket, Key }))));
}

/** Makes the private bucket and lets the web app upload to it from the browser. Safe to run again. */
export async function prepareBucket(webOrigins: string[]): Promise<void> {
    try {
        await storage.send(new CreateBucketCommand({ Bucket }));
    } catch (err) {
        if (!(err instanceof Error && err.name === "BucketAlreadyOwnedByYou")) throw err;
    }
    await storage.send(new PutBucketCorsCommand({
        Bucket,
        CORSConfiguration: {
            CORSRules: [{ AllowedOrigins: webOrigins, AllowedMethods: ["GET", "POST"], AllowedHeaders: ["*"], MaxAgeSeconds: 3600 }],
        },
    }));
}
