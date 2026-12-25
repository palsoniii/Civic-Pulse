import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { v4 as uuidv4 } from "uuid";
import { AppError } from "@civicpulse/shared-middleware";
import { prisma } from "../prisma/client";
import { createRedisClient } from "@civicpulse/shared-redis";
import { env } from "../config/env";
import type { Prisma, User } from "@prisma/client";

const BCRYPT_ROUNDS = 10;
const REFRESH_TOKEN_TTL_DAYS = 7;
/** Two tabs may refresh at once. Within this window the loser is refused but the session survives. */
const PARALLEL_REFRESH_MS = 10_000;
/** Compared against when the email is unknown, so both cases take the same time. */
const DUMMY_HASH = bcrypt.hashSync("no-such-user", BCRYPT_ROUNDS);

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

export interface TokenPair {
    accessToken: string;
    refreshToken: string;
    jti: string;
}

export interface JwtPayload {
    sub: string;
    role: string;
    email: string;
    jti: string;
}

function parseDurationToSeconds(raw: string): number {
    const match = raw.trim().match(/^(\d+)([smhd]?)$/i);
    if (!match) {
        throw new AppError(500, "Invalid JWT expiry configuration", "INVALID_JWT_EXPIRY");
    }

    const value = Number(match[1]);
    const unit = (match[2] || "s").toLowerCase();

    switch (unit) {
        case "s":
            return value;
        case "m":
            return value * 60;
        case "h":
            return value * 60 * 60;
        case "d":
            return value * 24 * 60 * 60;
        default:
            throw new AppError(500, "Invalid JWT expiry configuration", "INVALID_JWT_EXPIRY");
    }
}

const ACCESS_TOKEN_TTL = env.JWT_EXPIRY;
const ACCESS_TOKEN_TTL_SECONDS = parseDurationToSeconds(ACCESS_TOKEN_TTL);
const ACCESS_TOKEN_TTL_OPTION = ACCESS_TOKEN_TTL as jwt.SignOptions["expiresIn"];

// ─────────────────────────────────────────────
// Hash helpers
// ─────────────────────────────────────────────

export async function hashPassword(plain: string): Promise<string> {
    return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

export async function verifyPassword(plain: string, hash: string | undefined): Promise<boolean> {
    const matches = await bcrypt.compare(plain, hash ?? DUMMY_HASH);
    return matches && hash !== undefined;
}

/** A fast hash is enough here: the token is 256 random bits, so it cannot be guessed. */
function hashToken(raw: string): string {
    return createHash("sha256").update(raw).digest("hex");
}

// ─────────────────────────────────────────────
// issueTokens
// ─────────────────────────────────────────────

export async function issueTokens(
    user: User,
    family?: string,
    db: Prisma.TransactionClient = prisma
): Promise<TokenPair> {
    const jti = uuidv4();
    const tokenFamily = family ?? uuidv4();

    const accessToken = jwt.sign(
        { sub: user.id, role: user.role, email: user.email, jti },
        env.JWT_SECRET,
        { expiresIn: ACCESS_TOKEN_TTL_OPTION }
    );

    const rawRefresh = randomBytes(32).toString("base64url");
    const tokenHash = hashToken(rawRefresh);
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60_000);

    await db.refreshToken.create({
        data: { tokenHash, userId: user.id, expiresAt, family: tokenFamily },
    });

    return { accessToken, refreshToken: rawRefresh, jti };
}

// ─────────────────────────────────────────────
// rotateRefreshToken
// ─────────────────────────────────────────────

export async function rotateRefreshToken(rawRefreshToken: string): Promise<TokenPair & { user: User }> {
    const token = await prisma.refreshToken.findUnique({
        where: { tokenHash: hashToken(rawRefreshToken) },
        include: { user: true },
    });

    if (!token || token.expiresAt < new Date()) {
        throw new AppError(401, "Invalid refresh token", "INVALID_REFRESH");
    }

    if (token.revoked) {
        if (token.revokedAt && Date.now() - token.revokedAt.getTime() < PARALLEL_REFRESH_MS) {
            throw new AppError(401, "Refresh token already used", "TOKEN_ROTATED");
        }
        // Token reuse detected — revoke entire family
        await prisma.refreshToken.updateMany({
            where: { family: token.family, revoked: false },
            data: { revoked: true, revokedAt: new Date() },
        });
        throw new AppError(401, "Refresh token reused — session revoked", "TOKEN_REUSE");
    }

    return prisma.$transaction(async (tx) => {
        // The condition makes this atomic: only one parallel request can revoke the token
        const { count } = await tx.refreshToken.updateMany({
            where: { id: token.id, revoked: false },
            data: { revoked: true, revokedAt: new Date() },
        });
        if (count === 0) {
            throw new AppError(401, "Refresh token already used", "TOKEN_ROTATED");
        }
        return { ...(await issueTokens(token.user, token.family, tx)), user: token.user };
    });
}

// ─────────────────────────────────────────────
// logout
// ─────────────────────────────────────────────

export async function logout(jti: string, rawRefreshToken?: string): Promise<void> {
    if (rawRefreshToken) {
        await prisma.refreshToken.updateMany({
            where: { tokenHash: hashToken(rawRefreshToken), revoked: false },
            data: { revoked: true, revokedAt: new Date() },
        });
    }

    const redis = createRedisClient();
    await redis.set(`jti:${jti}`, "1", "EX", ACCESS_TOKEN_TTL_SECONDS);
}
