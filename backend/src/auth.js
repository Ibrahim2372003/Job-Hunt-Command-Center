import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const JWT_EXPIRY = "7d";
const BCRYPT_ROUNDS = 10;

function getSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET is not set. Copy .env.example to .env and fill it in.");
  }
  return secret;
}

export async function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password, passwordHash) {
  return bcrypt.compare(password, passwordHash);
}

export function signToken(userId) {
  return signSessionToken(userId);
}

/**
 * Signs a token that also records how the session was obtained. A guest
 * token is read-only (enforced in requireAuth below), and a demo token
 * belongs to a throwaway demo account. Ordinary signup/login tokens carry
 * neither flag and behave exactly as before.
 */
export function signSessionToken(userId, { guest = false, demo = false } = {}) {
  const claims = { sub: userId };
  if (guest) claims.guest = true;
  if (demo) claims.demo = true;
  return jwt.sign(claims, getSecret(), { expiresIn: JWT_EXPIRY });
}

/**
 * Returns the userId on a valid token, or null on any failure
 * (expired, malformed, wrong signature) — callers decide what a null
 * means (usually a 401), this function just doesn't throw for
 * ordinary "the token isn't good" cases.
 */
export function verifyToken(token) {
  try {
    const payload = jwt.verify(token, getSecret());
    return payload.sub;
  } catch {
    return null;
  }
}

/**
 * Same verification as verifyToken, but keeps the session flags so
 * requireAuth can tell a guest or demo token from an ordinary one. Null
 * on any failure, like verifyToken.
 */
export function verifySession(token) {
  try {
    const payload = jwt.verify(token, getSecret());
    if (!payload || typeof payload.sub !== "string") return null;
    return { userId: payload.sub, guest: payload.guest === true, demo: payload.demo === true };
  } catch {
    return null;
  }
}

/**
 * Express middleware: reads `Authorization: Bearer <token>`, verifies
 * it, and attaches `req.userId`. Missing header, malformed header,
 * or an invalid/expired token are all the same outcome to the
 * caller — 401 — on purpose; distinguishing them in the response
 * would leak information about why a token failed for no real
 * benefit to a legitimate client.
 */
/** Methods a read-only guest session is allowed to use. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");

  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({ error: "unauthorized", message: "Missing or malformed Authorization header." });
  }

  const session = verifySession(token);
  if (!session) {
    return res.status(401).json({ error: "unauthorized", message: "Invalid or expired token." });
  }

  // Guest mode is read-only on the server, not just in the UI: a guest
  // token cannot reach any route that writes, whatever the client sends.
  if (session.guest && !SAFE_METHODS.has(req.method)) {
    return res.status(403).json({
      error: "guest_read_only",
      message: "Guest mode is read-only. Create a free account to make changes.",
    });
  }

  req.userId = session.userId;
  req.isGuest = session.guest;
  req.isDemo = session.demo;
  next();
}
