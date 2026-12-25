import { Router } from "express";
import { authMiddleware } from "../middleware/auth.middleware";
import { limitPerUser } from "../middleware/ratelimit.middleware";
import { services } from "../config/services";
import { createServiceProxy } from "./proxy.utils";

const router = Router();

const proxy = createServiceProxy(services.notifications);

// All notification routes require auth + rate limiting
router.use(authMiddleware, limitPerUser, proxy);

export default router;
