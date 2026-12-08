import baseTest from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { createPrismaClient } from "../src/db.js";
import { DEMO_APPLICATIONS, SHOWCASE_EMAIL } from "../src/demo.js";

// Same contract as the other DB-backed suites: these tests create and
// delete rows against a real Postgres database, so they only run when
// TEST_DATABASE_URL points at a dedicated test database.
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const test = (name, fn) => baseTest(name, { skip: !TEST_DATABASE_URL && "TEST_DATABASE_URL is not set" }, fn);

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-secret-not-for-production";

async function request(app, method, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      const url = `http://localhost:${port}${urlPath}`;
      const headers = {};
      if (body) headers["Content-Type"] = "application/json";
      if (token) headers["Authorization"] = `Bearer ${token}`;
      fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined })
        .then(async (res) => {
          const payload = await res.json();
          server.close();
          resolve({ status: res.status, body: payload });
        })
        .catch((err) => {
          server.close();
          reject(err);
        });
    });
  });
}

function makeApp(prisma) {
  return createApp({ prisma, openaiClient: { responses: { create: async () => ({ usage: {}, output_text: "{}" }) } } });
}

async function startDemo(app) {
  const res = await request(app, "POST", "/auth/demo");
  assert.equal(res.status, 201, `demo start must succeed (got ${res.status}: ${JSON.stringify(res.body)})`);
  return res.body;
}

async function signUpAndGetToken(app) {
  const email = `demo-suite-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
  const res = await request(app, "POST", "/auth/signup", { email, password: "longenough1" });
  assert.equal(res.status, 201, `signup must succeed (got ${res.status}: ${JSON.stringify(res.body)})`);
  return res.body.token;
}

test("POST /auth/demo: creates a demo session seeded with sample applications", async () => {
  const prisma = createPrismaClient(TEST_DATABASE_URL);
  const app = makeApp(prisma);

  const demo = await startDemo(app);
  assert.equal(demo.mode, "demo");
  assert.match(demo.user.email, /@demo\.jobhunt\.local$/, "demo accounts live on a domain nobody can sign up with");

  const list = await request(app, "GET", "/applications", undefined, demo.token);
  assert.equal(list.status, 200);
  assert.equal(list.body.length, DEMO_APPLICATIONS.length, "every sample application is seeded");

  await request(app, "DELETE", "/auth/demo", undefined, demo.token);
  await prisma.$disconnect();
});

test("demo sessions are isolated from each other", async () => {
  const prisma = createPrismaClient(TEST_DATABASE_URL);
  const app = makeApp(prisma);

  const first = await startDemo(app);
  const second = await startDemo(app);

  const created = await request(
    app,
    "POST",
    "/applications",
    { company: "Only In Demo One", role: "Engineer", jobDescription: "A role that exists in one demo only." },
    first.token
  );
  assert.equal(created.status, 201);

  const firstList = await request(app, "GET", "/applications", undefined, first.token);
  const secondList = await request(app, "GET", "/applications", undefined, second.token);

  assert.ok(firstList.body.some((a) => a.company === "Only In Demo One"));
  assert.ok(!secondList.body.some((a) => a.company === "Only In Demo One"), "one demo visitor never sees another's rows");

  await request(app, "DELETE", "/auth/demo", undefined, first.token);
  await request(app, "DELETE", "/auth/demo", undefined, second.token);
  await prisma.$disconnect();
});

test("demo sessions cannot see a real account's applications", async () => {
  const prisma = createPrismaClient(TEST_DATABASE_URL);
  const app = makeApp(prisma);

  const userToken = await signUpAndGetToken(app);
  await request(
    app,
    "POST",
    "/applications",
    { company: "Real Employer", role: "Engineer", jobDescription: "A real user's private row." },
    userToken
  );

  const demo = await startDemo(app);
  const demoList = await request(app, "GET", "/applications", undefined, demo.token);
  assert.ok(!demoList.body.some((a) => a.company === "Real Employer"));

  await request(app, "DELETE", "/auth/demo", undefined, demo.token);
  await prisma.$disconnect();
});

test("POST /auth/guest: read-only session over the shared showcase account", async () => {
  const prisma = createPrismaClient(TEST_DATABASE_URL);
  const app = makeApp(prisma);

  const res = await request(app, "POST", "/auth/guest");
  assert.equal(res.status, 200);
  assert.equal(res.body.mode, "guest");
  assert.equal(res.body.user.email, null, "a guest has no email to show");

  const list = await request(app, "GET", "/applications", undefined, res.body.token);
  assert.equal(list.status, 200);
  assert.equal(list.body.length, DEMO_APPLICATIONS.length);

  const showcase = await prisma.user.findUnique({ where: { email: SHOWCASE_EMAIL } });
  assert.ok(showcase?.isShowcase, "guest reads come from the showcase account");
  await prisma.$disconnect();
});

test("guest tokens are rejected on every write, server-side", async () => {
  const prisma = createPrismaClient(TEST_DATABASE_URL);
  const app = makeApp(prisma);

  const guest = await request(app, "POST", "/auth/guest");
  const token = guest.body.token;

  const list = await request(app, "GET", "/applications", undefined, token);
  const someId = list.body[0].id;

  const create = await request(
    app,
    "POST",
    "/applications",
    { company: "Nope", role: "Nope", jobDescription: "Nope" },
    token
  );
  assert.equal(create.status, 403);
  assert.equal(create.body.error, "guest_read_only");

  const patch = await request(
    app,
    "PATCH",
    `/applications/${someId}`,
    { company: "Nope", role: "Nope", jobDescription: "Nope" },
    token
  );
  assert.equal(patch.status, 403);
  assert.equal(patch.body.error, "guest_read_only");

  const del = await request(app, "DELETE", `/applications/${someId}`, undefined, token);
  assert.equal(del.status, 403);

  const tailor = await request(app, "POST", `/applications/${someId}/tailor`, { baseBullets: ["x"] }, token);
  assert.equal(tailor.status, 403);

  const report = await request(app, "POST", `/applications/${someId}/report`, undefined, token);
  assert.equal(report.status, 403);

  // Nothing changed underneath: the row is still there.
  const after = await request(app, "GET", "/applications", undefined, token);
  assert.equal(after.body.length, list.body.length);

  await prisma.$disconnect();
});

test("guest cannot see a demo visitor's rows", async () => {
  const prisma = createPrismaClient(TEST_DATABASE_URL);
  const app = makeApp(prisma);

  const demo = await startDemo(app);
  await request(
    app,
    "POST",
    "/applications",
    { company: "Demo Only Row", role: "Engineer", jobDescription: "Written by a demo visitor." },
    demo.token
  );

  const guest = await request(app, "POST", "/auth/guest");
  const guestList = await request(app, "GET", "/applications", undefined, guest.body.token);
  assert.ok(!guestList.body.some((a) => a.company === "Demo Only Row"));

  await request(app, "DELETE", "/auth/demo", undefined, demo.token);
  await prisma.$disconnect();
});

test("DELETE /auth/demo: removes the throwaway account and its data", async () => {
  const prisma = createPrismaClient(TEST_DATABASE_URL);
  const app = makeApp(prisma);

  const demo = await startDemo(app);
  const demoUserId = demo.user.id;

  const exit = await request(app, "DELETE", "/auth/demo", undefined, demo.token);
  assert.equal(exit.status, 200);
  assert.deepEqual(exit.body, { deleted: true });

  assert.equal(await prisma.user.findUnique({ where: { id: demoUserId } }), null);
  assert.equal(await prisma.application.count({ where: { userId: demoUserId } }), 0);

  await prisma.$disconnect();
});

test("DELETE /auth/demo: refuses a real account and a guest token", async () => {
  const prisma = createPrismaClient(TEST_DATABASE_URL);
  const app = makeApp(prisma);

  const userToken = await signUpAndGetToken(app);
  const res = await request(app, "DELETE", "/auth/demo", undefined, userToken);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { deleted: false }, "a real account is never deleted by the demo exit route");

  const guest = await request(app, "POST", "/auth/guest");
  const guestExit = await request(app, "DELETE", "/auth/demo", undefined, guest.body.token);
  assert.equal(guestExit.status, 403);

  await prisma.$disconnect();
});

test("real signup and login are unchanged", async () => {
  const prisma = createPrismaClient(TEST_DATABASE_URL);
  const app = makeApp(prisma);

  const email = `still-works-${Date.now()}@example.com`;
  const signup = await request(app, "POST", "/auth/signup", { email, password: "longenough1" });
  assert.equal(signup.status, 201);

  const login = await request(app, "POST", "/auth/login", { email, password: "longenough1" });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.email, email);

  // A normal account starts empty and can write.
  const list = await request(app, "GET", "/applications", undefined, login.body.token);
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 0);

  const created = await request(
    app,
    "POST",
    "/applications",
    { company: "Still Works", role: "Engineer", jobDescription: "Normal accounts keep writing." },
    login.body.token
  );
  assert.equal(created.status, 201);

  await prisma.$disconnect();
});
