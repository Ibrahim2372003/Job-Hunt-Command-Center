import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "./auth.js";

/**
 * Demo and guest mode for the public link on a CV.
 *
 * Two separate ideas, deliberately not the same account:
 *
 * - Demo: every visitor who clicks "Try the demo" gets a brand new user
 *   row of their own (`isDemo`), seeded with the sample applications
 *   below. Because it is an ordinary user row, every existing ownership
 *   check ("where: { userId: req.userId }") keeps demo visitors apart
 *   from each other and from real users with no new code.
 * - Guest: one shared showcase user (`isShowcase`) that nobody can log
 *   into. A guest token points at that row, so a guest can only ever
 *   read the sample data, and `requireAuth` refuses every write from a
 *   guest token before it reaches a route.
 */

const DEMO_EMAIL_DOMAIN = "demo.jobhunt.local";
export const SHOWCASE_EMAIL = `guest-showcase@${DEMO_EMAIL_DOMAIN}`;

/**
 * Sample applications. Fictional companies and example.com links on
 * purpose: this is demo data, and nothing here should send a visitor to
 * a real employer's page or imply a real application was made.
 */
export const DEMO_APPLICATIONS = [
  {
    company: "Northwind Labs",
    role: "Junior Full-Stack Developer",
    jobUrl: "https://jobs.example.com/northwind-labs/junior-full-stack",
    status: "APPLIED",
    jobDescription:
      "Build and ship features across a React dashboard and a Node.js API. You will own small vertical slices: the form, the endpoint behind it, the migration, and the tests. We use TypeScript, PostgreSQL and Prisma, and we review every pull request.",
    daysAgo: 3,
  },
  {
    company: "Cairo Byte",
    role: "Backend Developer (Node.js)",
    jobUrl: "https://jobs.example.com/cairo-byte/backend-node",
    status: "INTERVIEW",
    jobDescription:
      "Own the REST API behind a multi-tenant SaaS product used by four client apps. Expect Node.js, Express, PostgreSQL, tenant isolation in SQL, and a strong testing culture with Jest and Supertest. You will work directly with the front-end team on contract changes.",
    daysAgo: 9,
  },
  {
    company: "Halcyon Health",
    role: "Software Engineer I",
    jobUrl: "https://jobs.example.com/halcyon-health/software-engineer-1",
    status: "SAVED",
    jobDescription:
      "TypeScript and NestJS services for a patient-facing scheduling product. The team cares about audit trails, careful data modelling and accessibility. Bonus: experience with background jobs and queues.",
    daysAgo: 1,
  },
  {
    company: "Atlas Freight",
    role: "Frontend Developer (React)",
    jobUrl: "https://jobs.example.com/atlas-freight/frontend-react",
    status: "OFFER",
    jobDescription:
      "React 18, TanStack Query and a shared design system for an internal logistics dashboard used in three countries, including full right-to-left support. You will pair with a designer and keep the component library consistent.",
    daysAgo: 21,
  },
  {
    company: "Mint & Co",
    role: "Full-Stack Developer",
    jobUrl: "https://jobs.example.com/mint-and-co/full-stack",
    status: "REJECTED",
    jobDescription:
      "Early-stage team building a subscription product on Next.js, PostgreSQL and Stripe. Wide scope: you would touch the marketing site, the checkout flow and the admin screens in the same week.",
    daysAgo: 34,
  },
  {
    company: "Nahda Analytics",
    role: "Junior Backend Engineer",
    jobUrl: "https://jobs.example.com/nahda-analytics/junior-backend",
    status: "APPLIED",
    jobDescription:
      "Node.js services that ingest and normalise client data into PostgreSQL. Interest in data pipelines, idempotency and clean error handling matters more than years of experience.",
    daysAgo: 6,
  },
];

/** One plausible tailored resume, so the report tool in the demo has something to render. */
const DEMO_TAILORED_BULLETS = [
  "Built REST endpoints and Prisma models for a multi-tenant SaaS API, with tenant isolation enforced in SQL.",
  "Shipped React and Next.js screens that stream AI results, including loading, empty and error states.",
  "Added validation and tests around authentication and data writes, keeping regressions out of main.",
];

function daysAgoDate(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

/**
 * Fills a user row with the sample applications. Idempotent per user: a
 * user that already has applications is left alone.
 */
export async function seedDemoApplications(prisma, userId) {
  const existing = await prisma.application.count({ where: { userId } });
  if (existing > 0) return { seeded: false };

  for (const sample of DEMO_APPLICATIONS) {
    const createdAt = daysAgoDate(sample.daysAgo);
    const application = await prisma.application.create({
      data: {
        userId,
        company: sample.company,
        role: sample.role,
        jobUrl: sample.jobUrl,
        jobDescription: sample.jobDescription,
        status: sample.status,
        createdAt,
        updatedAt: createdAt,
      },
    });

    // The interview-stage application carries a tailored resume so the
    // "PDF report" tool in the demo produces a real file instead of
    // asking the visitor to run the AI step first (which needs an API key).
    if (sample.status === "INTERVIEW") {
      await prisma.tailoredResume.create({
        data: {
          applicationId: application.id,
          bullets: DEMO_TAILORED_BULLETS,
          model: "demo-sample",
          promptTokens: 0,
          completionTokens: 0,
          costUsd: 0,
        },
      });
    }
  }

  return { seeded: true };
}

/** A throwaway account for one demo visitor. */
export async function createDemoUser(prisma) {
  const email = `demo-${randomUUID()}@${DEMO_EMAIL_DOMAIN}`;
  // Nobody knows this password: the account exists only for the token
  // handed back to the visitor who created it.
  const passwordHash = await hashPassword(randomBytes(24).toString("base64url"));
  const user = await prisma.user.create({ data: { email, passwordHash, isDemo: true } });
  await seedDemoApplications(prisma, user.id);
  return user;
}

/** The shared read-only showcase account guests browse. */
export async function getOrCreateShowcaseUser(prisma) {
  const existing = await prisma.user.findUnique({ where: { email: SHOWCASE_EMAIL } });
  if (existing) return existing;

  try {
    const user = await prisma.user.create({
      data: {
        email: SHOWCASE_EMAIL,
        passwordHash: await hashPassword(randomBytes(24).toString("base64url")),
        isShowcase: true,
      },
    });
    await seedDemoApplications(prisma, user.id);
    return user;
  } catch (err) {
    // Two guests arriving at once: the loser of the race just reads the
    // row the winner created.
    if (err.code === "P2002") {
      const user = await prisma.user.findUnique({ where: { email: SHOWCASE_EMAIL } });
      if (user) return user;
    }
    throw err;
  }
}

/**
 * Removes a demo account and everything it owns when the visitor leaves.
 * Only demo accounts can be deleted this way: a real account's id would
 * be refused even if someone built a token for it.
 */
export async function deleteDemoUser(prisma, userId) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isDemo) return { deleted: false };

  const applications = await prisma.application.findMany({ where: { userId }, select: { id: true } });
  const applicationIds = applications.map((a) => a.id);

  await prisma.$transaction([
    prisma.report.deleteMany({ where: { applicationId: { in: applicationIds } } }),
    prisma.tailoredResume.deleteMany({ where: { applicationId: { in: applicationIds } } }),
    prisma.application.deleteMany({ where: { userId } }),
    prisma.user.delete({ where: { id: userId } }),
  ]);

  return { deleted: true };
}

/**
 * Small in-memory limiter for the demo endpoint. A demo click creates a
 * user row and six applications, so it should not be free to hammer.
 * In-memory is enough here: one process, and the worst case after a
 * restart is a visitor getting a fresh allowance.
 */
export function createRateLimiter({ windowMs, max }) {
  const hits = new Map();

  return {
    allow(key) {
      const now = Date.now();
      const recent = (hits.get(key) ?? []).filter((ts) => now - ts < windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return false;
      }
      recent.push(now);
      hits.set(key, recent);
      // Keep the map from growing without bound on a long-lived process.
      if (hits.size > 5000) {
        for (const [k, v] of hits) {
          if (v.every((ts) => now - ts >= windowMs)) hits.delete(k);
        }
      }
      return true;
    },
  };
}
