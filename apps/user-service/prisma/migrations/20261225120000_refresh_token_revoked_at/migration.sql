-- Nullable, so the previous version keeps working while both run.
ALTER TABLE "RefreshToken" ADD COLUMN "revokedAt" TIMESTAMP(3);
