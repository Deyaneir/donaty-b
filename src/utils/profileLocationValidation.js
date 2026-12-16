const validateProfileLocationCoordinates = (payload = {}) => {
  const hasLatitude = Object.prototype.hasOwnProperty.call(
    payload,
    "latitudResidencia"
  );
  const hasLongitude = Object.prototype.hasOwnProperty.call(
    payload,
    "longitudResidencia"
  );

  if (!hasLatitude && !hasLongitude) return { coordinates: {} };
  if (!hasLatitude || !hasLongitude) {
    return { error: "Debes enviar ambas coordenadas de ubicación" };
  }

  const isCoordinateValue = (value) =>
    (typeof value === "number" && Number.isFinite(value))
    || (
      typeof value === "string"
      && value.trim() !== ""
      && Number.isFinite(Number(value))
    );
  if (
    !isCoordinateValue(payload.latitudResidencia)
    || !isCoordinateValue(payload.longitudResidencia)
  ) {
    return { error: "Las coordenadas de ubicación no son válidas" };
  }

  const latitude = Number(payload.latitudResidencia);
  const longitude = Number(payload.longitudResidencia);
  if (
    !Number.isFinite(latitude)
    || latitude < -90
    || latitude > 90
    || !Number.isFinite(longitude)
    || longitude < -180
    || longitude > 180
  ) {
    return { error: "Las coordenadas de ubicación no son válidas" };
  }

  return {
    coordinates: {
      latitudResidencia: latitude,
      longitudResidencia: longitude,
    },
  };
};

export { validateProfileLocationCoordinates };
