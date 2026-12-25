# 6. Photos go straight to private storage and are always re-encoded

**Status:** accepted, 2026-12-25

## Context
Citizens attach photos to complaints, and other citizens can see those complaints. Phone photos contain the GPS position where they were taken. Files are large compared to everything else the gateway handles. Production storage will probably be Oracle Object Storage, so only common S3 features are safe to use.

## Decision
- **The browser sends the file to storage with a signed form (S3 POST), not a signed PUT.** Only a form can carry a size limit that storage itself enforces. It also fixes the key and the type.
- **media-service asks complaint-service who filed the complaint**, with a signed call. A local copy built from `complaints:events` would be behind at the one moment it matters: the web app asks for the upload a moment after creating the complaint. It would also need a backfill. The price: no new uploads while complaint-service is down.
- **A worker decodes the photo and writes a new WebP image** (at most 1600 pixels, and a 480-pixel preview). That proves it is a photo and leaves all metadata behind. Files above 64 million pixels are refused before they are decoded. No link is ever made for an original; it is deleted after 30 minutes, and so is an upload nobody confirmed.
- **Confirming only changes `PENDING` to `PROCESSING`** and writes `media.confirmed` to the outbox in the same transaction. A second confirm finds nothing to change. Processing uses the event handling of [ADR 3](0003-event-retries.md). A file that is no photo fails at once; other failures are tried 6 times in about 3 minutes, then the photo is marked as failed and the owner sees it.
- **`media.uploaded` keeps its fields**, but `url` and `thumbnail_url` now hold object keys. complaint-service asks media-service for links after reading its cache, so an expired link is never cached. Without media-service, complaints are shown without photos.
- **Locally, storage is [Versity Gateway](https://github.com/versity/versitygw)**: Apache 2.0, maintained, 37 MB, and about 20 MiB of memory. SeaweedFS and RustFS images are around 290 MB. `minio/minio` can no longer be pulled.

## Consequences
- Two addresses for one storage: `S3_ENDPOINT` for services, `S3_PUBLIC_URL` for browsers and in every signature. The web app's Content-Security-Policy allows exactly the second.
- Someone with a link can open the photo for up to 15 minutes.
- A complaint-service from before this change stores the keys and shows them as broken images, because it does not know how to ask for links. Update complaint-service before the web app offers photos.
- The storage container refuses forms over 4 KB that do not end with a line break. Browsers and curl send it; Node's own `FormData` does not.

## Before using Oracle Object Storage
Its documentation describes [signed forms with a size limit](https://docs.oracle.com/en-us/iaas/Content/Object/s3-post-upload.htm). Its [list of supported S3 calls](https://docs.oracle.com/en-us/iaas/Content/Object/Tasks/s3compatibleapi_topic-Amazon_S3_Compatibility_API_Support.htm) does not mention bucket CORS rules or signed links. Not tested. Check there: an upload from the web app's address, a photo link, a file that is too big, and that the bucket is private.
