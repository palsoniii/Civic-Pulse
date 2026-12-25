import type { Request, Response, NextFunction } from "express";
import { AppError } from "./AppError";

export interface Viewer {
  id: string | undefined;
  isAdmin: boolean;
}

/** The user behind a request. Only trustworthy after `requireService`. */
export function getViewer(req: Request): Viewer {
  const role = req.headers["x-user-role"];
  return {
    id: req.headers["x-user-id"] as string | undefined,
    isAdmin: role === "ADMIN" || role === "SUPERADMIN",
  };
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  next(getViewer(req).isAdmin ? undefined : new AppError(403, "Admin access required", "FORBIDDEN"));
}
