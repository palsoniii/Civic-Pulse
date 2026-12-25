import { Router, type Request } from "express";
import { z } from "zod";
import { AppError, getViewer, requireService } from "@civicpulse/shared-middleware";
import { IdParamsSchema } from "@civicpulse/shared-types";
import { MAX_BYTES, photoLinks } from "../services/storage";
import { confirmUpload, listUploads, startUpload } from "../services/upload.service";

const StartUploadSchema = z.object({
    complaintId: z.string().uuid(),
    contentType: z.enum(["image/jpeg", "image/png", "image/webp"], "Photos must be JPEG, PNG or WebP"),
    size: z.number().int().min(1, "The file is empty").max(MAX_BYTES, "Photos can be 10 MB at most"),
});
const ListQuerySchema = z.object({ complaintId: z.string().uuid() });
const LinksSchema = z.object({ keys: z.array(z.string()).max(100) });

/** Never undefined: Prisma leaves an undefined filter out, which would match everyone's uploads. */
function userId(req: Request): string {
    const { id } = getViewer(req);
    if (!id) throw new AppError(400, "Missing x-user-id header", "MISSING_USER_ID");
    return id;
}

const router = Router();

// For complaint-service, which decides who may see a complaint
router.post("/links", requireService("complaint-service"), (req, res, next) => {
    void (async () => {
        res.json({ links: await photoLinks(LinksSchema.parse(req.body).keys) });
    })().catch(next);
});

router.use(requireService("gateway"));

router.post("/uploads", (req, res, next) => {
    void (async () => {
        const { complaintId, contentType } = StartUploadSchema.parse(req.body);
        res.status(201).json(await startUpload(complaintId, contentType, userId(req)));
    })().catch(next);
});

router.get("/uploads", (req, res, next) => {
    void (async () => {
        res.json(await listUploads(ListQuerySchema.parse(req.query).complaintId, userId(req)));
    })().catch(next);
});

router.post("/uploads/:id/confirm", (req, res, next) => {
    void (async () => {
        res.status(202).json(await confirmUpload(IdParamsSchema.parse(req.params).id, userId(req)));
    })().catch(next);
});

export default router;
