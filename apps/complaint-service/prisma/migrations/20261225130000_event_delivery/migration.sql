-- Works with the version before this one, which writes "complaintId" and knows none of the new columns.
ALTER TABLE "Outbox" ADD COLUMN "seq" BIGSERIAL NOT NULL, ADD COLUMN "key" TEXT;
UPDATE "Outbox" SET "key" = "complaintId" WHERE "key" IS NULL;

CREATE FUNCTION outbox_fill_key() RETURNS trigger AS $$
BEGIN
    NEW."key" := COALESCE(NEW."key", NEW."complaintId", NEW."id");
    RETURN NEW;
END
$$ LANGUAGE plpgsql;
CREATE TRIGGER outbox_fill_key BEFORE INSERT ON "Outbox" FOR EACH ROW EXECUTE FUNCTION outbox_fill_key();

-- CreateIndex
CREATE INDEX "Outbox_unpublished_idx" ON "Outbox"("key", "seq") WHERE NOT "published";
CREATE INDEX "Outbox_publishedAt_idx" ON "Outbox"("publishedAt");

-- CreateTable
CREATE TABLE "ProcessedEvent" (
    "group" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedEvent_pkey" PRIMARY KEY ("group","eventId")
);

-- CreateIndex
CREATE INDEX "ProcessedEvent_processedAt_idx" ON "ProcessedEvent"("processedAt");
