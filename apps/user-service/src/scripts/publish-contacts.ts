import "../config/env";
import { prisma } from "../prisma/client";
import { enqueueContact } from "../services/user.service";

/**
 * One-off: announces every existing user, so notification-service knows how to reach accounts created before
 * it kept its own contacts. Safe to run again. The events go out through the outbox of a running worker.
 */
export async function publishContacts(): Promise<number> {
    let count = 0;
    let after: string | undefined;
    for (;;) {
        const users = await prisma.user.findMany({
            take: 500,
            orderBy: { id: "asc" },
            ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        });
        if (users.length === 0) return count;
        for (const user of users) await enqueueContact(prisma, "user.updated", user);
        count += users.length;
        after = users[users.length - 1].id;
    }
}

if (require.main === module) {
    publishContacts()
        .then((count) => console.info(`[user-service] Queued ${count} contact(s)`))
        .catch((err) => { console.error("[user-service] Publishing contacts failed:", err); process.exitCode = 1; })
        .finally(() => prisma.$disconnect());
}
