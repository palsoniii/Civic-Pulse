-- CreateTable
CREATE TABLE "ComplaintView" (
    "id" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "priority" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ComplaintView_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ComplaintView_status_idx" ON "ComplaintView"("status");
