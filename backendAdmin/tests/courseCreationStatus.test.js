import { test, describe, before, after, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import jwt from "jsonwebtoken";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "course-creation-status-test-secret";

const { default: app } = await import("../server.js");
const { Admin, AdminAuditEvent, AdminNotification, Course } = await import("../models/index.js");
const { COURSE_STATUSES, DEFAULT_COURSE_STATUS, INITIAL_COURSE_STATUSES } =
  await import("../models/Course.js");

const regularAdmin = {
  id: 2,
  name: "Admin",
  email: "admin@test.dev",
  role: "admin",
  status: "active",
};
const superAdmin = {
  id: 1,
  name: "Root",
  email: "root@test.dev",
  role: "superadmin",
  status: "active",
};

const adminToken = jwt.sign(
  { id: regularAdmin.id, role: regularAdmin.role },
  process.env.JWT_SECRET,
);
const superAdminToken = jwt.sign(
  { id: superAdmin.id, role: superAdmin.role },
  process.env.JWT_SECRET,
);

let server;
let base;

before(async () => {
  server = app.listen(0);
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.closeAllConnections?.();
  server.close();
});

beforeEach(() => {
  mock.method(console, "log", () => {});
  mock.method(console, "error", () => {});
  mock.method(Admin, "findByPk", async (id) => {
    if (Number(id) === superAdmin.id) return superAdmin;
    if (Number(id) === regularAdmin.id) return regularAdmin;
    return null;
  });
  mock.method(AdminNotification, "create", async (data) => data);
});

afterEach(() => mock.restoreAll());

const call = async (method, path, body, token = adminToken) => {
  const res = await fetch(base + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const basePayload = {
  title: "Drafting APIs",
  category: "Backend",
  priceValue: 499,
  currency: "INR",
};

describe("Course status vocabulary", () => {
  test("model shares established status vocabulary and allows only published or disabled on creation", () => {
    assert.deepEqual(COURSE_STATUSES, ["published", "disabled", "deleted"]);
    assert.deepEqual(INITIAL_COURSE_STATUSES, ["published", "disabled"]);
    assert.equal(DEFAULT_COURSE_STATUS, "published");
    assert.equal(Course.rawAttributes.status.defaultValue, DEFAULT_COURSE_STATUS);
    assert.deepEqual(Course.rawAttributes.status.validate.isIn, [COURSE_STATUSES]);
  });
});

describe("POST /api/admin/courses initial status", () => {
  test("defaults to published when status is omitted", async () => {
    const createMock = mock.method(Course, "create", async (data) => ({ id: 10, ...data }));

    const res = await call("POST", "/api/admin/courses", basePayload);

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.status, "published");
    assert.equal(createMock.mock.calls.length, 1);
    assert.equal(createMock.mock.calls[0].arguments[0].status, "published");
  });

  test("creates a course as published when status is 'published'", async () => {
    const createMock = mock.method(Course, "create", async (data) => ({ id: 11, ...data }));

    const res = await call("POST", "/api/admin/courses", {
      ...basePayload,
      status: "published",
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.status, "published");
    assert.equal(createMock.mock.calls.length, 1);
    assert.equal(createMock.mock.calls[0].arguments[0].status, "published");
  });

  test("creates a course as disabled when status is 'disabled'", async () => {
    const createMock = mock.method(Course, "create", async (data) => ({ id: 12, ...data }));

    const res = await call("POST", "/api/admin/courses", {
      ...basePayload,
      status: "disabled",
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.status, "disabled");
    assert.equal(createMock.mock.calls.length, 1);
    assert.equal(createMock.mock.calls[0].arguments[0].status, "disabled");
  });

  test("rejects 'deleted' and unknown initial statuses with 400 without creating a course", async () => {
    const createMock = mock.method(Course, "create", async (data) => ({ id: 99, ...data }));
    const invalidStatuses = [
      "deleted",
      "draft",
      "archived",
      "PUBLISHED",
      " disabled ",
      "",
      null,
      123,
      true,
      ["disabled"],
      { value: "disabled" },
    ];

    for (const status of invalidStatuses) {
      const res = await call("POST", "/api/admin/courses", { ...basePayload, status });

      assert.equal(res.status, 400, `expected 400 for status=${JSON.stringify(status)}`);
      assert.equal(res.body.success, false);
      assert.equal(res.body.message, "Invalid status. Must be one of: published, disabled");
    }

    assert.equal(createMock.mock.calls.length, 0);
  });

  test("rejects 'deleted' initial status even for superadmin without creating a course", async () => {
    const createMock = mock.method(Course, "create", async (data) => ({ id: 100, ...data }));

    const res = await call(
      "POST",
      "/api/admin/courses",
      { ...basePayload, status: "deleted" },
      superAdminToken,
    );

    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.message, "Invalid status. Must be one of: published, disabled");
    assert.equal(createMock.mock.calls.length, 0);
  });

  test("preserves required title check without creating a course", async () => {
    const createMock = mock.method(Course, "create", async (data) => ({ id: 101, ...data }));

    const res = await call("POST", "/api/admin/courses", {
      category: "Backend",
      status: "disabled",
    });

    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.message, "Title is required");
    assert.equal(createMock.mock.calls.length, 0);
  });
});

describe("Course creation and status workflow integration", () => {
  test("disabled course appears in admin list and can later be published via existing status endpoint", async () => {
    const records = new Map();
    let nextId = 1;

    const toRecord = (data) => {
      const record = {
        ...data,
        async save() {
          records.set(record.id, record);
          return record;
        },
      };
      return record;
    };

    mock.method(Course, "create", async (data) => {
      const record = toRecord({
        id: nextId++,
        ...data,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      records.set(record.id, record);
      return record;
    });

    mock.method(Course, "findAll", async () => [...records.values()]);
    mock.method(Course, "findByPk", async (id) => records.get(Number(id)) ?? null);
    const transaction = { id: "tx", LOCK: { UPDATE: "UPDATE" } };
    const transactionMock = mock.method(Course.sequelize, "transaction", async (work) =>
      work(transaction),
    );
    const auditMock = mock.method(AdminAuditEvent, "create", async (data) => data);
    const notifyMock = AdminNotification.create;

    // 1. Create as disabled
    const created = await call("POST", "/api/admin/courses", {
      ...basePayload,
      status: "disabled",
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.status, "disabled");
    const courseId = created.body.data.id;

    // 2. Appears in admin course list as disabled
    const listBefore = await call("GET", "/api/admin/courses");
    assert.equal(listBefore.status, 200);
    assert.equal(listBefore.body.data.length, 1);
    assert.equal(listBefore.body.data[0].id, courseId);
    assert.equal(listBefore.body.data[0].status, "disabled");

    // 3. Publish through the existing status workflow
    const published = await call("PATCH", `/api/admin/courses/${courseId}/status`, {
      status: "published",
    });
    assert.equal(published.status, 200);
    assert.equal(published.body.success, true);
    assert.equal(published.body.message, "Course status updated to 'published'");
    assert.equal(published.body.data.status, "published");
    assert.equal(transactionMock.mock.calls.length, 1);
    assert.equal(auditMock.mock.calls.length, 1);
    assert.equal(auditMock.mock.calls[0].arguments[0].action, "course.status_changed");
    assert.deepEqual(auditMock.mock.calls[0].arguments[0].metadata, {
      previousStatus: "disabled",
      status: "published",
    });
    assert.equal(auditMock.mock.calls[0].arguments[1].transaction, transaction);
    assert.equal(notifyMock.mock.calls.length, 1);
    assert.equal(notifyMock.mock.calls[0].arguments[0].title, "Course Published");

    // 4. Admin list now reflects published status
    const listAfter = await call("GET", "/api/admin/courses");
    assert.equal(listAfter.status, 200);
    assert.equal(listAfter.body.data[0].status, "published");
  });

  test("existing status endpoint still enforces valid statuses and superadmin soft-delete", async () => {
    const invalidRes = await call("PATCH", "/api/admin/courses/1/status", { status: "draft" });
    assert.equal(invalidRes.status, 400);
    assert.equal(invalidRes.body.success, false);
    assert.equal(
      invalidRes.body.message,
      "Invalid status. Must be one of: published, disabled, deleted",
    );

    const forbiddenRes = await call("PATCH", "/api/admin/courses/1/status", { status: "deleted" });
    assert.equal(forbiddenRes.status, 403);
    assert.equal(forbiddenRes.body.success, false);
    assert.equal(forbiddenRes.body.message, "Only superadmin can soft-delete courses");
  });
});
