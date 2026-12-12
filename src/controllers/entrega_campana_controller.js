import mongoose from "mongoose";
import { unlink } from "node:fs/promises";
import { uploadImage, deleteImage } from "../helpers/cloudinaryImages.js";
import Campana from "../models/Campana.js";
import Donacion from "../models/Donacion.js";
import EntregaCampana from "../models/EntregaCampana.js";
import {
  createCampaignDelivery,
  findCampaignPrincipalPoint,
  getCampaignDeliveryReadiness,
  isCampaignFinished,
} from "../services/campaignDelivery.js";
import { publishCampaignEvent } from "../services/domainEvents.js";
import { isCollectorAssignedToPoint } from "../utils/pickupPoints.js";
import {
  buildGeneralDeliveryFilter,
  buildPointDeliveryFilter,
} from "../utils/campaignDeliveryScope.js";

const MAX_DELIVERY_IMAGES = 10;

const serializeDeliverySummary = (delivery) => ({
  recibeNombre: delivery.recibeNombre,
  recibeIdentificacion: delivery.recibeIdentificacion,
  recibeInstitucion: delivery.recibeInstitucion,
  fecha: delivery.fecha,
  fechaEntrega: delivery.fechaEntrega,
  observacion: delivery.observacion,
  entregadoPor: delivery.entregadoPor,
});

const serializeCampaignDelivery = (delivery, { point = null } = {}) => {
  const record = typeof delivery?.toObject === "function"
    ? delivery.toObject()
    : { ...delivery };
  const pointData = record.puntoRecoleccionDatos || point || null;
  const principal = record.recolectorPrincipal;
  const campaign = record.campana;
  const receiverName = [
    record.nombresReceptor,
    record.apellidosReceptor,
  ].map((part) => String(part ?? "").trim()).filter(Boolean).join(" ");
  return {
    tipoEntrega: record.tipoEntrega || "general",
    puntoRecoleccion: pointData
      ? {
          _id: String(record.puntoRecoleccionRef ?? pointData._id ?? ""),
          nombre: pointData.nombre || record.puntoRecoleccionNombre || "",
          edificioId: pointData.edificioId ?? null,
          nombreEdificio: pointData.nombreEdificio || "",
          edificio: pointData.edificio || "",
          piso: pointData.piso || "",
          aula: pointData.aula || "",
          horariosAtencion: pointData.horariosAtencion || [],
          descripcion: pointData.descripcion || "",
          estado: pointData.estado || "",
          direccion: pointData.direccion || "",
          referenciasLugar: pointData.referenciasLugar || "",
          telefonoContacto: pointData.telefonoContacto || "",
          latitud: pointData.latitud ?? null,
          longitud: pointData.longitud ?? null,
        }
      : record.puntoRecoleccionRef
        ? {
            _id: String(record.puntoRecoleccionRef),
            nombre: record.puntoRecoleccionNombre || "",
          }
        : null,
    entrega: {
      recibeNombre: receiverName || record.receptor || "",
      receptor: record.receptor || "",
      nombresReceptor: record.nombresReceptor || "",
      apellidosReceptor: record.apellidosReceptor || "",
      recibeIdentificacion: record.recibeIdentificacion || "",
      recibeInstitucion: record.recibeInstitucion || "",
      telefonoReceptor: record.telefonoReceptor || "",
      cargoReceptor: record.cargoReceptor || "",
      descripcionBienes: record.descripcionBienes || "",
      fecha: record.fechaEntrega || null,
      fechaEntrega: record.fechaEntrega || null,
      observacion: record.observacion || "",
      entregadoPor: [
        record.recolectorPrincipalNombre || principal?.nombre || "",
        record.recolectorPrincipalApellido || principal?.apellido || "",
      ].filter(Boolean).join(" "),
    },
    campana: {
      id: String(campaign?._id ?? campaign ?? record.campana ?? ""),
      nombre: campaign?.nombre || record.campanaNombre || "",
    },
    tablas: (record.clasificaciones || []).map((classification) => ({
      clasificacion: classification.nombre,
      filas: (record.productos || [])
        .filter((product) =>
          String(product.clasificacionId || "") === String(classification.clasificacionId || "")
        )
        .map((product) => ({
          producto: product.nombreBien || "",
          cantidad: product.cantidad ?? null,
        })),
      total: classification.cantidadTotal || 0,
    })),
    productos: record.productos || [],
    evidencias: (record.evidencias || []).map((evidence) => ({
      ...(evidence._id ? { id: String(evidence._id) } : {}),
      imagenUrl: evidence.imagenUrl,
      fecha: evidence.fecha ?? null,
    })),
    donaciones: record.donaciones || [],
  };
};

const consultarEntregaGeneral = async (req, res) => {
  try {
    const user = req.user;
    const campaignId = req.params.campaignId || req.params.campanaId;
    if (!user?._id) return res.status(401).json({ msg: "No autenticado" });
    if (!mongoose.isValidObjectId(campaignId)) {
      return res.status(400).json({ msg: "El identificador de campaña no es válido" });
    }
    const delivery = await EntregaCampana.findOne(
      buildGeneralDeliveryFilter({ campana: campaignId })
    )
      .populate("recolectorPrincipal", "nombre apellido")
      .populate("campana", "nombre")
      .lean();
    if (!delivery) {
      return res.status(404).json({
        msg: "La entrega general de esta campaña aún no ha sido registrada",
      });
    }
    const role = String(user.rol || "").toLowerCase();
    if (role === "donante") {
      const donationIds = (delivery.donaciones || [])
        .map((entry) => entry.donacion?._id ?? entry.donacion)
        .filter(Boolean);
      const ownsDonation = donationIds.length
        ? await Donacion.exists({
            _id: { $in: donationIds },
            campana: campaignId,
            donante: user._id,
          })
        : false;
      if (!ownsDonation) {
        return res.status(403).json({
          msg: "Solo puedes consultar la entrega de una campaña a la que pertenece una de tus donaciones",
        });
      }
      const serialized = serializeCampaignDelivery(delivery);
      return res.status(200).json({
        entregaGeneral: serializeDeliverySummary(serialized.entrega),
        campana: serialized.campana,
      });
    }

    if (
      role !== "admin"
      && String(delivery.recolectorPrincipal?._id ?? delivery.recolectorPrincipal)
        !== String(user._id)
    ) {
      return res.status(403).json({
        msg: "Solo el recolector principal que registró la entrega puede consultarla",
      });
    }

    return res.status(200).json(serializeCampaignDelivery(delivery));
  } catch (error) {
    console.error("Error consultando la entrega general:", error.message || error);
    return res.status(500).json({
      msg: "No se pudo consultar la entrega general",
    });
  }
};

const consultarEntregaPunto = async (req, res) => {
  try {
    const campaignId = req.params.campaignId || req.params.campanaId;
    const { pointId } = req.params;
    if (!mongoose.isValidObjectId(campaignId) || !mongoose.isValidObjectId(pointId)) {
      return res.status(400).json({ msg: "Los identificadores de campaña y punto no son válidos" });
    }

    const campaign = await Campana.findById(campaignId)
      .select("_id nombre puntosRecoleccion")
      .lean();
    if (!campaign) return res.status(404).json({ msg: "La campaña no existe" });
    const point = (campaign.puntosRecoleccion || []).find(
      (item) => String(item._id) === String(pointId)
    );
    if (!point) return res.status(404).json({ msg: "El punto no existe en esta campaña" });

    const delivery = await EntregaCampana.findOne(
      buildPointDeliveryFilter(campaign._id, pointId)
    )
      .populate("recolectorPrincipal", "nombre apellido")
      .lean();
    if (!delivery) {
      return res.status(404).json({
        msg: "La entrega de este punto aún no ha sido registrada",
      });
    }

    const role = String(req.user?.rol || "").toLowerCase();
    if (role === "donante") {
      const donationIds = (delivery.donaciones || [])
        .map((entry) => entry.donacion?._id ?? entry.donacion)
        .filter(Boolean);
      const ownsDonation = donationIds.length
        ? await Donacion.exists({
            _id: { $in: donationIds },
            campana: campaignId,
            donante: req.user._id,
          })
        : false;
      if (!ownsDonation) {
        return res.status(403).json({
          msg: "Solo puedes consultar la entrega de un punto al que pertenece una de tus donaciones",
        });
      }
      const serialized = serializeCampaignDelivery(delivery, { point });
      return res.status(200).json({
        entregaPunto: {
          registrada: true,
          entrega: serializeDeliverySummary(serialized.entrega),
          evidencias: serialized.evidencias,
          puntoRecoleccion: serialized.puntoRecoleccion,
        },
        campana: { id: String(campaign._id), nombre: campaign.nombre || "" },
      });
    }

    if (
      role !== "admin"
      && !isCollectorAssignedToPoint(point, req.user?._id)
    ) {
      return res.status(403).json({
        msg: "Solo los recolectores asignados a este punto pueden consultar su entrega",
      });
    }
    return res.status(200).json(serializeCampaignDelivery(delivery, { point }));
  } catch (error) {
    console.error("Error consultando la entrega del punto:", error.message || error);
    return res.status(500).json({
      msg: "No se pudo consultar la entrega de este punto",
    });
  }
};

const getDeliveryImages = (files = {}) => {
  const normalize = (value) => value == null ? [] : Array.isArray(value) ? value : [value];
  return [...normalize(files.imagen), ...normalize(files.imagenes)];
};

const consultarEstadoEntregaGeneral = async (req, res) => {
  try {
    const collectorId = req.user?._id;
    const campaignId = req.params.campaignId || req.params.campanaId;
    const pointId = req.params.pointId || null;
    if (!collectorId) return res.status(401).json({ msg: "No autenticado" });
    if (!mongoose.isValidObjectId(campaignId)) {
      return res.status(400).json({ msg: "El identificador de campaña no es válido" });
    }
    if (pointId && !mongoose.isValidObjectId(pointId)) {
      return res.status(400).json({ msg: "El identificador del punto no es válido" });
    }

    const campaign = await Campana.findById(campaignId)
      .select("_id estado activa fechaFin puntosRecoleccion responsablesCampana")
      .lean();
    if (!campaign) return res.status(404).json({ msg: "La campaña no existe" });
    if (
      pointId
      && !(campaign.puntosRecoleccion || []).some(
        (point) => String(point._id) === String(pointId)
      )
    ) {
      return res.status(404).json({ msg: "El punto no existe en esta campaña" });
    }

    const readiness = await getCampaignDeliveryReadiness({
      campaign,
      collectorId,
      pointId,
    });
    const motivos = [];
    if (!readiness.esRecolectorPrincipal) motivos.push("no_es_recolector_principal");
    if (!pointId && !readiness.campanaFinalizada) {
      motivos.push("campana_no_finalizada");
    }
    if (!readiness.recolectorHabilitado) motivos.push("recolector_no_habilitado");
    if (!readiness.totalDonaciones) motivos.push("sin_donaciones");
    if (readiness.totalDonaciones && !readiness.todasEnEntrega) {
      motivos.push("donaciones_pendientes");
    }
    if (readiness.donacionesSinClasificacion) {
      motivos.push("donaciones_sin_clasificacion");
    }
    if (readiness.entregaRegistrada) motivos.push("entrega_ya_registrada");

    return res.status(200).json({
      campanaId: String(campaign._id),
      puedeRegistrarEntrega: readiness.puedeRegistrarEntrega,
      puedeEntregar: readiness.puedeEntregar,
      esRecolectorPrincipal: readiness.esRecolectorPrincipal,
      campanaFinalizada: readiness.campanaFinalizada,
      todasEnEntrega: readiness.todasEnEntrega,
      totalDonaciones: readiness.totalDonaciones,
      donacionesPendientes: readiness.donacionesPendientes,
      donacionesSinClasificacion: readiness.donacionesSinClasificacion,
      entregaRegistrada: readiness.entregaRegistrada,
      motivos,
      ...(pointId ? { puntoRecoleccionId: String(pointId) } : {}),
      ...(process.env.CAMPAIGN_DELIVERY_DEBUG === "true"
        ? { debug: readiness.debug }
        : {}),
    });
  } catch (error) {
    console.error("Error consultando estado de entrega:", error.message || error);
    return res.status(500).json({
      msg: "No se pudo consultar el estado de la entrega",
    });
  }
};

const registrarEntregaGeneral = async (req, res) => {
  const images = getDeliveryImages(req.files);
  const uploadedImages = [];
  try {
    const collectorId = req.user?._id;
    const campaignId = req.params?.campaignId || req.params?.campanaId;
    const pointId = req.params?.pointId || null;
    const receptorInput = req.body?.recibeNombre ?? req.body?.receptor;
    const receptor = typeof receptorInput === "string" ? receptorInput.trim() : "";
    const submittedDate = req.body?.fecha ?? req.body?.fechaEntrega;

    if (!collectorId) return res.status(401).json({ msg: "No autenticado" });
    if (!mongoose.isValidObjectId(campaignId)) {
      return res.status(400).json({ msg: "El identificador de campaña no es válido" });
    }
    if (pointId && !mongoose.isValidObjectId(pointId)) {
      return res.status(400).json({ msg: "El identificador del punto no es válido" });
    }
    if (!receptor || receptor.length > 180) {
      return res.status(400).json({
        msg: "Indica el nombre de la persona o institución receptora (máximo 180 caracteres)",
      });
    }
    const nombresReceptor = String(req.body?.nombresReceptor ?? "").trim();
    const apellidosReceptor = String(req.body?.apellidosReceptor ?? "").trim();
    const recibeIdentificacion = String(req.body?.recibeIdentificacion ?? "").trim();
    const recibeInstitucion = String(req.body?.recibeInstitucion ?? "").trim();
    const telefonoReceptor = String(req.body?.telefonoReceptor ?? "").trim();
    const cargoReceptor = String(req.body?.cargoReceptor ?? "").trim();
    const observacion = String(req.body?.observacion ?? "").trim();
    const descripcionBienes = String(
      req.body?.descripcionBienes ?? observacion
    ).trim();
    if (telefonoReceptor && !/^\d{10}$/.test(telefonoReceptor)) {
      return res.status(400).json({
        msg: "El teléfono de quien recibe debe tener exactamente 10 dígitos, sin espacios ni símbolos",
      });
    }
    if (
      nombresReceptor.length > 120
      || apellidosReceptor.length > 120
      || (Boolean(nombresReceptor) !== Boolean(apellidosReceptor))
      || recibeIdentificacion.length > 40
      || recibeInstitucion.length > 180
      || cargoReceptor.length > 120
      || descripcionBienes.length > 2000
      || observacion.length > 2000
    ) {
      return res.status(400).json({
        msg: "Los datos del receptor no son válidos (nombres/apellidos, teléfono, cargo o descripción)",
      });
    }
    if (
      submittedDate !== undefined
      && (
        typeof submittedDate !== "string"
        || !submittedDate.trim()
        || Number.isNaN(new Date(submittedDate).getTime())
      )
    ) {
      return res.status(400).json({ msg: "La fecha de entrega no es válida" });
    }
    if (images.length > MAX_DELIVERY_IMAGES) {
      return res.status(400).json({
        msg: `Puedes adjuntar hasta ${MAX_DELIVERY_IMAGES} fotografías de evidencia`,
      });
    }

    const campaign = await Campana.findById(campaignId)
      .select("_id nombre estado activa fechaFin periodoAcademico puntosRecoleccion")
      .lean();
    if (!campaign) return res.status(404).json({ msg: "La campaña no existe" });
    if (
      pointId
      && !(campaign.puntosRecoleccion || []).some(
        (point) => String(point._id) === String(pointId)
      )
    ) {
      return res.status(404).json({ msg: "El punto no existe en esta campaña" });
    }
    if (!pointId && !isCampaignFinished(campaign)) {
      return res.status(409).json({ msg: "La campaña todavía no ha finalizado" });
    }
    const isPrincipal = findCampaignPrincipalPoint(campaign, collectorId, pointId);
    if (!isPrincipal) {
      return res.status(403).json({
        msg: "Solo el recolector principal de un punto de la campaña puede registrar la entrega",
      });
    }

    for (const image of images) {
      uploadedImages.push(
        await uploadImage(
          image,
          pointId
            ? "donaty/evidencias/entrega-puntos"
            : "donaty/evidencias/entrega-campana"
        )
      );
    }
    const entregaGeneral = await createCampaignDelivery({
      campaignId,
      collectorId,
      pointId,
      receptor,
      nombresReceptor,
      apellidosReceptor,
      recibeIdentificacion,
      recibeInstitucion,
      telefonoReceptor,
      cargoReceptor,
      observacion,
      descripcionBienes,
      fechaEntrega: submittedDate ? new Date(submittedDate) : new Date(),
      evidencias: uploadedImages.map((image) => ({
        ...image,
        fecha: new Date(),
      })),
    });

    uploadedImages.length = 0;
    await publishCampaignEvent(
      req,
      pointId ? "campaign.point-delivery.registered" : "campaign.delivery.registered",
      campaign
    );
    return res.status(201).json({
      msg: pointId
        ? "Entrega del punto registrada correctamente"
        : "Entrega general de campaña registrada correctamente",
      ...(pointId
        ? { entregaPunto: serializeCampaignDelivery(entregaGeneral) }
        : { entregaGeneral: serializeCampaignDelivery(entregaGeneral) }),
    });
  } catch (error) {
    for (const image of uploadedImages) {
      try {
        await deleteImage(image.imagenPublicId);
      } catch (cleanupError) {
        console.error(
          "No se pudo limpiar una evidencia de entrega no registrada:",
          cleanupError.message || cleanupError
        );
      }
    }
    console.error("Error registrando la entrega de campaña:", error.message || error);
    return res.status(error.statusCode || 500).json({
      msg: error.statusCode ? error.message : "Error al registrar la entrega de campaña",
    });
  } finally {
    for (const image of images) {
      if (!image?.tempFilePath) continue;
      try {
        await unlink(image.tempFilePath);
      } catch (error) {
        if (error.code !== "ENOENT") {
          console.error(
            "No se pudo limpiar el archivo temporal de entrega general:",
            error.message || error
          );
        }
      }
    }
  }
};

export {
  consultarEntregaGeneral,
  consultarEntregaPunto,
  consultarEstadoEntregaGeneral,
  registrarEntregaGeneral,
};
