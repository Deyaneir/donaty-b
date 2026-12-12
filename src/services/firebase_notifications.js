import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";
import FcmDevice from "../models/FcmDevice.js";
import NotificationEvent from "../models/NotificationEvent.js";

const firebaseConfig = {
  projectId: process.env.FIREBASE_PROJECT_ID,
  clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
  privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
};
const firebaseConfigured = Object.values(firebaseConfig).every(Boolean);
const firebaseAppName = "donaty-notifications";
const firebaseApp = firebaseConfigured
  ? (getApps().find((app) => app.name === firebaseAppName) ??
    initializeApp({
      credential: cert(firebaseConfig),
      projectId: firebaseConfig.projectId,
    }, firebaseAppName))
  : null;

if (!firebaseConfigured) {
  console.warn(
    "FCM deshabilitado: configura FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL y FIREBASE_PRIVATE_KEY."
  );
}

const VALID_ROLES = new Set(["donante", "recolector", "admin"]);
const INVALID_TOKEN_CODES = new Set([
  "messaging/invalid-registration-token",
  "messaging/registration-token-not-registered",
]);

const normalizeRecipients = (recipients) =>
  [...new Map(
    (recipients || [])
      .filter((recipient) =>
        recipient?.userId
        && VALID_ROLES.has(String(recipient.role || "").trim().toLowerCase())
      )
      .map((recipient) => {
        const role = String(recipient.role).trim().toLowerCase();
        const userId = recipient.userId;
        return [
          `${role}:${String(userId)}`,
          { userId, role, key: `${role}:${String(userId)}` },
        ];
      })
  ).values()];

const toFcmData = (data) =>
  Object.fromEntries(
    Object.entries(data && typeof data === "object" ? data : {}).map(([key, value]) => [
      key,
      value !== null && typeof value === "object"
        ? JSON.stringify(value)
        : String(value ?? ""),
    ])
  );

const errorCode = (error) =>
  String(error?.code || error?.name || "unknown");

const logError = (logger, message, error) => {
  logger.error(message, { code: errorCode(error) });
};

const pushStatusFor = ({ deviceCount, successCount, failureCount }) => {
  if (!deviceCount) return "no_devices";
  if (successCount && failureCount) return "partial_failure";
  if (successCount) return "sent";
  return "failed";
};

const createNotificationSender = ({
  app = firebaseApp,
  messagingFactory = getMessaging,
  deviceModel = FcmDevice,
  notificationModel = NotificationEvent,
  logger = console,
} = {}) => async ({ eventKey, recipients, title, body, data = {} }) => {
  if (!eventKey) return { status: "invalid_event" };

  const persisted = [];
  try {
    const normalizedRecipients = normalizeRecipients(recipients);
    if (!normalizedRecipients.length) return { status: "no_recipients" };

    for (const recipient of normalizedRecipients) {
      try {
        const upsertResult = await notificationModel.findOneAndUpdate(
          {
            eventKey,
            recipientId: recipient.userId,
            recipientRole: recipient.role,
          },
          {
            $setOnInsert: {
              eventKey,
              recipientId: recipient.userId,
              recipientRole: recipient.role,
              type: String(data.type || data.tipo || "notification"),
              title: String(title ?? ""),
              body: String(body ?? ""),
              donationId: data.donationId || data.donacionId || null,
              campaignId: data.campaignId || data.campanaId || null,
              conversationId: String(data.roomId || data.conversationId || ""),
              data,
              readAt: null,
              pushStatus: "pending",
            },
          },
          {
            upsert: true,
            new: true,
            setDefaultsOnInsert: true,
            includeResultMetadata: true,
          }
        );
        const hasResultMetadata =
          upsertResult
          && Object.hasOwn(upsertResult, "lastErrorObject");
        const notification = hasResultMetadata
          ? upsertResult.value
          : upsertResult;
        const alreadyDelivered =
          notification
          && ["sent", "partial_failure"].includes(notification.pushStatus);
        if (
          !notification
          || (
            hasResultMetadata
            && upsertResult.lastErrorObject.updatedExisting
            && alreadyDelivered
          )
        ) {
          continue;
        }
        persisted.push({ notification, recipient });
      } catch (error) {
        if (error?.code === 11000) continue;
        throw error;
      }
    }
    if (!persisted.length) return { status: "duplicate" };

    if (!app) {
      await Promise.all(persisted.map(({ notification, recipient }) =>
        notificationModel.updateOne(
          {
            _id: notification._id,
            recipientId: recipient.userId,
            recipientRole: recipient.role,
          },
            { $set: { pushStatus: "disabled" }, $unset: { pushSentAt: 1 } }
        )
      ));
      return { status: "disabled", persisted: persisted.length };
    }

    const deviceFilter = {
      active: true,
      $or: persisted.map(({ recipient }) => ({
        userId: recipient.userId,
        role: recipient.role,
      })),
    };
    const devices = await deviceModel.find(deviceFilter).select("token userId role").lean();
    const deliveries = new Map(
      persisted.map(({ notification, recipient }) => [
        recipient.key,
        { recipient, notification, deviceCount: 0, successCount: 0, failureCount: 0 },
      ])
    );
    const deviceRows = devices.filter((device) => {
      const key = `${String(device.role || "").toLowerCase()}:${String(device.userId)}`;
      const delivery = deliveries.get(key);
      if (!delivery || !device.token) return false;
      delivery.deviceCount += 1;
      return true;
    });

    const invalidTokens = [];
    if (deviceRows.length) {
      const messaging = messagingFactory(app);
      const safeData = toFcmData(data);
      for (let index = 0; index < deviceRows.length; index += 500) {
        const batch = deviceRows.slice(index, index + 500);
        let response;
        try {
          response = await messaging.sendEachForMulticast({
            tokens: batch.map((device) => device.token),
            notification: {
              title: String(title ?? ""),
              body: String(body ?? ""),
            },
            data: safeData,
            android: {
              priority: "high",
              notification: { channelId: "donaty_notifications" },
            },
          });
        } catch (error) {
          logError(logger, "Error enviando lote de notificaciones FCM:", error);
          for (const device of batch) {
            const key = `${String(device.role || "").toLowerCase()}:${String(device.userId)}`;
            deliveries.get(key).failureCount += 1;
          }
          continue;
        }

        for (const [responseIndex, device] of batch.entries()) {
          const item = response.responses[responseIndex];
          const key = `${String(device.role || "").toLowerCase()}:${String(device.userId)}`;
          const delivery = deliveries.get(key);
          if (!item) {
            delivery.failureCount += 1;
            logger.error("Firebase no devolvió resultado para un dispositivo FCM.", {
              code: "missing_response",
            });
            continue;
          }
          if (item.success) {
            delivery.successCount += 1;
            continue;
          }
          delivery.failureCount += 1;
          const code = errorCode(item.error);
          logger.error("Falló el envío de una notificación FCM a un dispositivo.", { code });
          if (INVALID_TOKEN_CODES.has(item.error?.code)) {
            invalidTokens.push(device.token);
          }
        }
      }
    }

    if (invalidTokens.length) {
      try {
        await deviceModel.updateMany(
          { token: { $in: invalidTokens }, active: true },
          { $set: { active: false } }
        );
      } catch (error) {
        logError(logger, "No se pudieron desactivar tokens FCM inválidos:", error);
      }
    }

    const results = [];
    for (const delivery of deliveries.values()) {
      const pushStatus = pushStatusFor(delivery);
      await notificationModel.updateOne(
        {
          _id: delivery.notification._id,
          recipientId: delivery.recipient.userId,
          recipientRole: delivery.recipient.role,
        },
        {
          $set: {
            pushStatus,
            ...(pushStatus === "sent" ? { pushSentAt: new Date() } : {}),
          },
          ...(pushStatus === "sent" ? {} : { $unset: { pushSentAt: 1 } }),
        }
      );
      results.push(pushStatus);
    }

    const successCount = [...deliveries.values()]
      .reduce((total, delivery) => total + delivery.successCount, 0);
    const failureCount = [...deliveries.values()]
      .reduce((total, delivery) => total + delivery.failureCount, 0);
    const status = results.every((result) => result === "no_devices")
      ? "no_devices"
      : results.every((result) => result === "sent")
        ? "sent"
        : successCount
          ? "partial_failure"
          : "failed";
    return {
      status,
      persisted: persisted.length,
      successCount,
      failureCount,
    };
  } catch (error) {
    logError(logger, "Error enviando notificación push:", error);
    await Promise.all(persisted.map(async ({ notification, recipient }) => {
      try {
        await notificationModel.updateOne(
          {
            _id: notification._id,
            recipientId: recipient.userId,
            recipientRole: recipient.role,
          },
          {
            $set: { pushStatus: "failed" },
            $unset: { pushSentAt: 1 },
          }
        );
      } catch (updateError) {
        logError(logger, "No se pudo actualizar el estado de una notificación:", updateError);
      }
    }));
    return { status: "failed" };
  }
};

const notifyUsers = createNotificationSender();

export { createNotificationSender, notifyUsers };
