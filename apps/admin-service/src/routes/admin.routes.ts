import { Router } from "express";
import { requireAdmin, requireService } from "@civicpulse/shared-middleware";
import { createDepartmentHandler, listDepartmentsHandler } from "../controllers/department.controller";
import { assignComplaintHandler, listAssignmentsHandler } from "../controllers/assignment.controller";
import { getDashboardSummaryHandler } from "../controllers/dashboard.controller";
import { getSlaViolationsHandler } from "../controllers/sla.controller";

const router = Router();

router.use(requireService("gateway"));
router.use(requireAdmin);

router.post("/departments", createDepartmentHandler);
router.get("/departments", listDepartmentsHandler);
router.get("/assignments", listAssignmentsHandler);
router.post("/complaints/:id/assign", assignComplaintHandler);
router.get("/dashboard/summary", getDashboardSummaryHandler);
router.get("/sla/violations", getSlaViolationsHandler);

export default router;
