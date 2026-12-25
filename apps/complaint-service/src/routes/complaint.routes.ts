import { Router } from "express";
import { requireAdmin, requireService } from "@civicpulse/shared-middleware";
import {
    createComplaintHandler,
    listComplaintsHandler,
    getMyComplaintsHandler,
    getComplaintByIdHandler,
    changeStatusHandler,
    getOwnerHandler,
} from "../controllers/complaint.controller";
import { getHistoryHandler } from "../controllers/history.controller";

const router = Router();

// media-service asks who may add photos
router.get("/:id/owner", requireService("media-service"), getOwnerHandler);

// All other complaint routes require a signed service token
router.use(requireService("gateway", "admin-service"));

// ── List / Create ──────────────────────────────────────────────────────────
router.post("/", createComplaintHandler);
router.get("/", listComplaintsHandler);

// ── User-specific ──────────────────────────────────────────────────────────
// NOTE: /my MUST be registered before /:id to avoid "my" being matched as an id
router.get("/my", getMyComplaintsHandler);

// ── Single complaint ───────────────────────────────────────────────────────
router.get("/:id", getComplaintByIdHandler);
router.patch("/:id/status", requireAdmin, changeStatusHandler);
router.get("/:id/history", getHistoryHandler);

export default router;
