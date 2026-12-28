import { Request, Response, NextFunction } from "express";
import { AppError, getViewer } from "@civicpulse/shared-middleware";
import {
    CreateComplaintSchema,
    IdParamsSchema,
    ListComplaintsQuerySchema,
    PageQuerySchema,
    UpdateComplaintStatusSchema,
} from "@civicpulse/shared-types";
import {
    createComplaint,
    listComplaints,
    getMyComplaints,
    getComplaintById,
    getReporterId,
    changeStatus,
} from "../services/complaint.service";
import { cached, invalidateComplaints } from "../cache/complaint.cache";
import { withPhotoLinks } from "../services/photo.service";
import { forViewer } from "../services/visibility.service";

// ─────────────────────────────────────────────
// POST /api/v1/complaints
// ─────────────────────────────────────────────

export async function createComplaintHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const reporterId = req.headers["x-user-id"] as string | undefined;
        if (!reporterId) {
            return next(new AppError(400, "Missing x-user-id header", "MISSING_USER_ID"));
        }

        const body = CreateComplaintSchema.parse(req.body);
        const lat = body.location?.lat ?? body.lat;
        const lng = body.location?.lng ?? body.lng;

        if (typeof lat !== "number" || typeof lng !== "number") {
            return next(new AppError(400, "Location is required", "VALIDATION_ERROR"));
        }

        const complaint = await createComplaint(
            { category: body.category, description: body.description, lat, lng, address: body.address, priority: body.priority },
            reporterId
        );
        await invalidateComplaints();

        res.status(201).json(complaint);
    } catch (err) {
        next(err);
    }
}

// ─────────────────────────────────────────────
// GET /api/v1/complaints
// ─────────────────────────────────────────────

export async function listComplaintsHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const query = ListComplaintsQuerySchema.parse(req.query);
        const result = await cached(`list:${JSON.stringify(query)}`, () => listComplaints(query));

        const viewer = getViewer(req);
        res.status(200).json({ ...result, data: result.data.map((complaint) => forViewer(complaint, viewer)) });
    } catch (err) {
        next(err);
    }
}

// ─────────────────────────────────────────────
// GET /api/v1/complaints/my
// ─────────────────────────────────────────────

export async function getMyComplaintsHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const reporterId = req.headers["x-user-id"] as string | undefined;
        if (!reporterId) {
            return next(new AppError(400, "Missing x-user-id header", "MISSING_USER_ID"));
        }

        const { page, limit } = PageQuerySchema.parse(req.query);
        res.status(200).json(await getMyComplaints(reporterId, page, limit));
    } catch (err) {
        next(err);
    }
}

// ─────────────────────────────────────────────
// GET /api/v1/complaints/:id
// ─────────────────────────────────────────────

export async function getComplaintByIdHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const { id } = IdParamsSchema.parse(req.params);
        const complaint = await cached(`detail:${id}`, () => getComplaintById(id));
        if (!complaint) {
            return next(new AppError(404, "Complaint not found", "COMPLAINT_NOT_FOUND"));
        }

        res.status(200).json(forViewer(await withPhotoLinks(complaint), getViewer(req)));
    } catch (err) {
        next(err);
    }
}

// ─────────────────────────────────────────────
// GET /api/v1/complaints/:id/owner (media-service only)
// ─────────────────────────────────────────────

export async function getOwnerHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const { id } = IdParamsSchema.parse(req.params);
        const reporterId = await getReporterId(id);
        if (!reporterId) {
            return next(new AppError(404, "Complaint not found", "COMPLAINT_NOT_FOUND"));
        }
        res.status(200).json({ reporterId });
    } catch (err) {
        next(err);
    }
}

// ─────────────────────────────────────────────
// PATCH /api/v1/complaints/:id/status
// ─────────────────────────────────────────────

export async function changeStatusHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const { id } = IdParamsSchema.parse(req.params);
        const changedBy = (req.headers["x-user-id"] as string | undefined) ?? "unknown";

        const body = UpdateComplaintStatusSchema.parse(req.body);
        const updated = await changeStatus(id, body, changedBy);

        if (!updated) {
            return next(new AppError(404, "Complaint not found", "COMPLAINT_NOT_FOUND"));
        }

        await invalidateComplaints();
        res.status(200).json(await withPhotoLinks(updated));
    } catch (err) {
        next(err);
    }
}
