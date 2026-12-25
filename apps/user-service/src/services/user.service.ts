import { enqueueEvent } from "@civicpulse/shared-redis";
import type { UserContactPayload } from "@civicpulse/shared-types";
import { prisma, type Prisma, type User } from "../prisma/client";

export type ProfileResponse = Pick<User, "id" | "email" | "role" | "phone">;

const PROFILE_FIELDS = { id: true, email: true, role: true, phone: true } as const;

/** Tells other services how to reach this user. Call in the transaction that changes the user. */
export async function enqueueContact(
    tx: Prisma.TransactionClient,
    type: "user.registered" | "user.updated",
    user: Pick<User, "id" | "email" | "phone" | "updatedAt">
): Promise<void> {
    const payload: UserContactPayload = { user_id: user.id, email: user.email, phone: user.phone };
    await enqueueEvent(tx, { type, origin: "user-service", key: user.id, payload, timestamp: user.updatedAt });
}

export async function getProfile(id: string): Promise<ProfileResponse | null> {
    return prisma.user.findUnique({ where: { id }, select: PROFILE_FIELDS });
}

export async function updateProfile(id: string, input: { phone?: string }): Promise<ProfileResponse> {
    return prisma.$transaction(async (tx) => {
        const user = await tx.user.update({
            where: { id },
            data: { phone: input.phone },
            select: { ...PROFILE_FIELDS, updatedAt: true },
        });
        await enqueueContact(tx, "user.updated", user);
        const { updatedAt: _updatedAt, ...profile } = user;
        return profile;
    });
}
