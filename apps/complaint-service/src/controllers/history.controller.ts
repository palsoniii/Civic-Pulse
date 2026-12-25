import { Request, Response, NextFunction } from "express";
import { AppError, getViewer } from "@civicpulse/shared-middleware";
import { IdParamsSchema } from "@civicpulse/shared-types";
import { getComplaintById } from "../services/complaint.service";
import { canSeeIdentities, hideChangedBy } from "../services/visibility.service";

// ─────────────────────────────────────────────
// GET /api/v1/complaints/:id/history
// ─────────────────────────────────────────────

export async function getHistoryHandler(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const { id } = IdParamsSchema.parse(req.params);
        const complaint = await getComplaintById(id);

        if (!complaint) {
            return next(new AppError(404, "Complaint not found", "COMPLAINT_NOT_FOUND"));
        }

        const { reporterId, history } = complaint;
        res.status(200).json(canSeeIdentities(reporterId, getViewer(req)) ? history : hideChangedBy(history));
    } catch (err) {
        next(err);
    }
}
