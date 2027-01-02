import test from "node:test";
import assert from "node:assert/strict";
import { updateSettingsSchema } from "../schemas/userSchema.js";

test("accepts all supported user preference settings", () => {
  const settings = {
    notifications: {
      emailNotifications: false,
      pushNotifications: true,
      courseUpdates: false,
      discussionReplies: true,
    },
    security: {
      twoFactorAuth: true,
      loginAlerts: false,
    },
    appearance: {
      theme: "dark",
      language: "hi",
    },
  };

  assert.deepEqual(updateSettingsSchema.parse(settings), settings);
});

test("accepts partial preference updates", () => {
  const settings = {
    appearance: {
      theme: "system",
    },
  };

  assert.deepEqual(updateSettingsSchema.parse(settings), settings);
});

test("rejects invalid notification values", () => {
  const settings = {
    notifications: {
      emailNotifications: "yes",
    },
  };

  assert.equal(updateSettingsSchema.safeParse(settings).success, false);
});

test("rejects unsupported themes", () => {
  const settings = {
    appearance: {
      theme: "blue",
    },
  };

  assert.equal(updateSettingsSchema.safeParse(settings).success, false);
});

test("rejects unsupported languages", () => {
  const settings = {
    appearance: {
      language: "xyz",
    },
  };

  assert.equal(updateSettingsSchema.safeParse(settings).success, false);
});

test("rejects invalid security values", () => {
  const settings = {
    security: {
      twoFactorAuth: "enabled",
    },
  };

  assert.equal(updateSettingsSchema.safeParse(settings).success, false);
});
