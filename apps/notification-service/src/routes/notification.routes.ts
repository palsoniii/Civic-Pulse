import { Router } from "express";
import { requireService } from "@civicpulse/shared-middleware";
import {
    getMyNotificationsHandler,
    markNotificationReadHandler,
    getPreferencesHandler,
    updatePreferencesHandler,
} from "../controllers/notification.controller";

const router = Router();

router.use(requireService("gateway"));

router.get("/me", getMyNotificationsHandler);
router.patch("/:id/read", markNotificationReadHandler);
router.get("/preferences", getPreferencesHandler);
router.patch("/preferences", updatePreferencesHandler);

export default router;
