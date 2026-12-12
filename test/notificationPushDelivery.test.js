import assert from "node:assert/strict";
import test from "node:test";
import FcmDevice from "../src/models/FcmDevice.js";
import {
  deactivateDevice,
  registerDevice,
} from "../src/controllers/notification_controller.js";
import { createNotificationSender } from "../src/services/firebase_notifications.js";

const responseStub = () => ({
  statusCode: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
  send() {
    return this;
  },
});

const createHarness = ({
  devices = [],
  app = {},
  sendEachForMulticast,
  logger = { error() {} },
} = {}) => {
  const events = new Map();
  const eventUpdates = [];
  const deviceUpdates = [];
  const eventModel = {
    async findOneAndUpdate(filter, update) {
      const key = `${filter.eventKey}:${filter.recipientRole}:${filter.recipientId}`;
      const updatedExisting = events.has(key);
      if (!events.has(key)) {
        events.set(key, {
          _id: `event-${events.size + 1}`,
          ...update.$setOnInsert,
          pushSentAt: null,
        });
      }
      return {
        value: events.get(key),
        lastErrorObject: { updatedExisting },
      };
    },
    async updateOne(filter, update) {
      const event = [...events.values()].find((item) => item._id === filter._id);
      if (event) Object.assign(event, update.$set);
      eventUpdates.push({ filter, update });
    },
  };
  const deviceModel = {
    find(filter) {
      assert.equal(filter.active, true);
      const recipients = filter.$or.map(({ userId, role }) => `${role}:${userId}`);
      const selected = devices.filter((device) =>
        device.active && recipients.includes(`${device.role}:${device.userId}`)
      );
      return {
        select(fields) {
          assert.equal(fields, "token userId role");
          return this;
        },
        lean: async () => selected,
      };
    },
    async updateMany(...args) {
      deviceUpdates.push(args);
    },
  };
  const sender = createNotificationSender({
    app,
    messagingFactory: () => ({ sendEachForMulticast }),
    deviceModel,
    notificationModel: eventModel,
    logger,
  });
  return { sender, events, eventUpdates, deviceUpdates };
};

test("registers and deactivates an FCM token for the authenticated account and role", async (t) => {
  let registration;
  let deactivation;
  t.mock.method(FcmDevice, "findOneAndUpdate", async (...args) => {
    registration = args;
  });
  t.mock.method(FcmDevice, "updateOne", async (...args) => {
    deactivation = args;
  });
  const user = { _id: "account-1", rol: "recolector" };
  const token = "private-fcm-token";
  const registeredResponse = responseStub();

  await registerDevice({
    user,
    body: { token, platform: "android", userId: "forged-id", role: "admin" },
  }, registeredResponse);

  assert.equal(registeredResponse.statusCode, 204);
  assert.deepEqual(registration[0], { token });
  assert.equal(registration[1].$set.userId, user._id);
  assert.equal(registration[1].$set.role, "recolector");
  assert.equal(registration[1].$set.active, true);
  assert.equal(registration[1].$set.platform, "android");

  const deactivatedResponse = responseStub();
  await deactivateDevice({ user, body: { token } }, deactivatedResponse);
  assert.equal(deactivatedResponse.statusCode, 204);
  assert.deepEqual(deactivation[0], {
    token,
    userId: user._id,
    role: "recolector",
  });
  assert.equal(deactivation[1].$set.active, false);
});

test("sends a notification payload only to active devices for each recipient role", async () => {
  let sentPayload;
  const harness = createHarness({
    devices: [
      { token: "donor-device-token", userId: "donor-1", role: "donante", active: true },
      { token: "admin-device-token", userId: "admin-1", role: "admin", active: true },
      { token: "inactive-device-token", userId: "donor-1", role: "donante", active: false },
      { token: "other-account-token", userId: "donor-other", role: "donante", active: true },
    ],
    sendEachForMulticast: async (payload) => {
      sentPayload = payload;
      return {
        responses: [{ success: true }, { success: true }],
        successCount: 2,
        failureCount: 0,
      };
    },
  });

  const result = await harness.sender({
    eventKey: "donation-status-1",
    recipients: [
      { userId: "donor-1", role: "DONANTE" },
      { userId: "admin-1", role: "admin" },
      { userId: "donor-2", role: "donante" },
    ],
    title: "Estado actualizado",
    body: "Tu donación fue entregada.",
    data: { type: "donation_status", donationId: "donation-1", details: { state: "entregada" } },
  });

  assert.equal(result.status, "partial_failure");
  assert.equal(result.successCount, 2);
  assert.equal(result.failureCount, 0);
  assert.deepEqual(sentPayload.notification, {
    title: "Estado actualizado",
    body: "Tu donación fue entregada.",
  });
  assert.equal(sentPayload.android.notification.channelId, "donaty_notifications");
  assert.deepEqual(sentPayload.data, {
    type: "donation_status",
    donationId: "donation-1",
    details: JSON.stringify({ state: "entregada" }),
  });
  assert.ok(Object.values(sentPayload.data).every((value) => typeof value === "string"));

  const events = [...harness.events.values()];
  assert.deepEqual(
    events.map(({ recipientId, recipientRole, pushStatus }) => ({
      recipientId,
      recipientRole,
      pushStatus,
    })),
    [
      { recipientId: "donor-1", recipientRole: "donante", pushStatus: "sent" },
      { recipientId: "admin-1", recipientRole: "admin", pushStatus: "sent" },
      { recipientId: "donor-2", recipientRole: "donante", pushStatus: "no_devices" },
    ]
  );
});

test("does not resend an already-delivered notification event", async () => {
  let sendCount = 0;
  const harness = createHarness({
    devices: [
      { token: "collector-device-token", userId: "collector-1", role: "recolector", active: true },
    ],
    sendEachForMulticast: async () => {
      sendCount += 1;
      return {
        responses: [{ success: true }],
        successCount: 1,
        failureCount: 0,
      };
    },
  });
  const notification = {
    eventKey: "campaign-assignment-retry",
    recipients: [{ userId: "collector-1", role: "recolector" }],
    title: "Asignación actualizada",
    body: "Se actualizó tu asignación.",
    data: { type: "collector_point_assignment" },
  };

  const firstResult = await harness.sender(notification);
  const retryResult = await harness.sender(notification);

  assert.equal(firstResult.status, "sent");
  assert.equal(retryResult.status, "duplicate");
  assert.equal(sendCount, 1);
  assert.equal(harness.events.size, 1);
});

test("retries an existing notification event after a failed push", async () => {
  let sendCount = 0;
  const harness = createHarness({
    devices: [
      { token: "collector-device-token", userId: "collector-1", role: "recolector", active: true },
    ],
    sendEachForMulticast: async () => {
      sendCount += 1;
      if (sendCount === 1) {
        throw Object.assign(new Error("temporary failure"), {
          code: "messaging/server-unavailable",
        });
      }
      return {
        responses: [{ success: true }],
        successCount: 1,
        failureCount: 0,
      };
    },
  });
  const notification = {
    eventKey: "campaign-assignment-retry-after-failure",
    recipients: [{ userId: "collector-1", role: "recolector" }],
    title: "Asignación actualizada",
    body: "Se actualizó tu asignación.",
    data: { type: "collector_point_assignment" },
  };

  const firstResult = await harness.sender(notification);
  const retryResult = await harness.sender(notification);

  assert.equal(firstResult.status, "failed");
  assert.equal(retryResult.status, "sent");
  assert.equal(sendCount, 2);
});

test("deactivates invalid FCM tokens without deactivating valid devices", async () => {
  const harness = createHarness({
    devices: [
      { token: "invalid-token", userId: "collector-1", role: "recolector", active: true },
      { token: "valid-token", userId: "collector-1", role: "recolector", active: true },
    ],
    sendEachForMulticast: async () => ({
      responses: [
        { success: false, error: { code: "messaging/registration-token-not-registered" } },
        { success: true },
      ],
      successCount: 1,
      failureCount: 1,
    }),
  });

  const result = await harness.sender({
    eventKey: "campaign-assignment-1",
    recipients: [{ userId: "collector-1", role: "recolector" }],
    title: "Asignación actualizada",
    body: "Se actualizó tu asignación.",
    data: { type: "collector_point_assignment" },
  });

  assert.equal(result.status, "partial_failure");
  assert.deepEqual(harness.deviceUpdates[0], [
    { token: { $in: ["invalid-token"] }, active: true },
    { $set: { active: false } },
  ]);
  assert.equal([...harness.events.values()][0].pushStatus, "partial_failure");
});

test("marks all affected events failed when Firebase Admin throws", async () => {
  const sensitiveToken = "must-not-appear-in-logs";
  const logEntries = [];
  const harness = createHarness({
    logger: { error: (...args) => logEntries.push(args) },
    devices: [{
      token: sensitiveToken,
      userId: "donor-1",
      role: "donante",
      active: true,
    }],
    sendEachForMulticast: async () => {
      const error = new Error(`Firebase rejected token ${sensitiveToken}`);
      error.code = "messaging/server-unavailable";
      throw error;
    },
  });
  const result = await harness.sender({
    eventKey: "failing-event",
    recipients: [{ userId: "donor-1", role: "donante" }],
    title: "Aviso",
    body: "Contenido",
  });

  assert.equal(result.status, "failed");
  assert.equal([...harness.events.values()][0].pushStatus, "failed");
  assert.equal([...harness.events.values()][0].pushSentAt, null);
  assert.ok(logEntries.length > 0);
  assert.doesNotMatch(JSON.stringify(logEntries), new RegExp(sensitiveToken));
});
