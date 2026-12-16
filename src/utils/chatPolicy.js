const TERMINAL_DONATION_STATES = new Set([
  "entregada",
  "cancelada",
  "devuelta",
  "no_recolectada",
]);

const getDonationRoomAccess = (user, donation, mode = "read") => {
  if (!user || !donation) return { ok: false, status: 401, msg: "No autenticado" };
  if (!donation.donante || !donation.recolector) {
    return { ok: false, status: 404, msg: "La donación todavía no tiene una conversación asignada" };
  }

  const role = String(user.rol || "").toLowerCase();
  const isDonor = role === "donante" && String(donation.donante) === String(user._id);
  const isAssignedCollector = role === "recolector" && donation.recolector &&
    String(donation.recolector) === String(user._id);
  if (!isDonor && !isAssignedCollector) {
    return { ok: false, status: 403, msg: "No autorizado para esta conversación" };
  }
  if (mode === "write" && TERMINAL_DONATION_STATES.has(donation.estado)) {
    return { ok: false, status: 409, msg: "La donación está finalizada; el chat es de solo lectura" };
  }
  return { ok: true, donation };
};

const adminCollectorRoom = (adminId, collectorId, campaignId, pointId) =>
  campaignId && pointId
    ? `admin:${adminId}:recolector:${collectorId}:campana:${campaignId}:punto:${pointId}`
    : `admin:${adminId}:recolector:${collectorId}`;

const parseAdminCollectorRoom = (room) => {
  const value = String(room || "");
  const contextualMatch =
    /^admin:([a-f\d]{24}):recolector:([a-f\d]{24}):campana:([a-f\d]{24}):punto:([a-f\d]{24})$/i.exec(value);
  if (contextualMatch) {
    return {
      adminId: contextualMatch[1],
      collectorId: contextualMatch[2],
      campaignId: contextualMatch[3],
      pointId: contextualMatch[4],
    };
  }
  const legacyMatch = /^admin:([a-f\d]{24}):recolector:([a-f\d]{24})$/i.exec(value);
  return legacyMatch
    ? { adminId: legacyMatch[1], collectorId: legacyMatch[2] }
    : null;
};

export {
  TERMINAL_DONATION_STATES,
  adminCollectorRoom,
  getDonationRoomAccess,
  parseAdminCollectorRoom,
};