const buildGeneralDeliveryFilter = (campaignFilter = {}) => ({
  ...campaignFilter,
  tipoEntrega: { $in: ["general", null] },
});

const buildPointDeliveryFilter = (campaignId, pointId) => ({
  campana: campaignId,
  puntoRecoleccionRef: pointId,
  tipoEntrega: { $in: ["punto", "general", null] },
});

export { buildGeneralDeliveryFilter, buildPointDeliveryFilter };
