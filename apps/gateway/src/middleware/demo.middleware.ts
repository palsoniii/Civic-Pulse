import { Router } from "express";
import { AppError } from "@civicpulse/shared-middleware";
import { limitInTotal, limitPerIp } from "./ratelimit.middleware";

const HOUR = 60 * 60;

/** Rules for a public demo, where everyone shares two accounts whose passwords are on the login page. */
export function demoRules(): Router {
    const router = Router();
    // Nobody can make us send mail to a stranger, and the shared admin never sees a real person's data
    router.post("/users/register", () => {
        throw new AppError(403, "This is a demo. Use one of the two accounts on the login page.", "REGISTRATION_CLOSED");
    });
    router.patch("/users/:id/profile", () => {
        throw new AppError(403, "The demo accounts cannot be changed", "DEMO_ACCOUNT");
    });
    router.post("/complaints", limitPerIp("demo-complaints", 20, HOUR));
    router.post("/media/uploads", limitPerIp("demo-uploads", 20, 24 * HOUR), limitInTotal("demo-uploads", 300, 24 * HOUR));
    return router;
}
