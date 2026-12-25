// For the local storage container. In production, create a private bucket by hand.
import { prepareBucket } from "../services/storage";

prepareBucket((process.env.ALLOWED_ORIGINS || "http://localhost:5173").split(",").map((origin) => origin.trim()))
    .then(() => console.info("[media-service] Bucket is ready"))
    .catch((err) => {
        console.error("[media-service] Cannot prepare the bucket", err);
        process.exitCode = 1;
    });
