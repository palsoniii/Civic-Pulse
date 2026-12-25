-- CreateIndex
CREATE INDEX "Complaint_createdAt_id_idx" ON "Complaint"("createdAt", "id");
CREATE INDEX "Complaint_reporterId_createdAt_idx" ON "Complaint"("reporterId", "createdAt");
CREATE INDEX "Complaint_status_createdAt_idx" ON "Complaint"("status", "createdAt");
CREATE INDEX "Complaint_category_createdAt_idx" ON "Complaint"("category", "createdAt");
CREATE INDEX "StatusHistory_complaintId_changedAt_idx" ON "StatusHistory"("complaintId", "changedAt");
CREATE INDEX "MediaRef_complaintId_idx" ON "MediaRef"("complaintId");
