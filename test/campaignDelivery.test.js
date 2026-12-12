import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  buildDeliveryGoodsDescription,
  buildDeliveryInventory,
  createCampaignDelivery,
  findCampaignPrincipalPoint,
  getCampaignDeliveryReadiness,
} from "../src/services/campaignDelivery.js";
import Clasificacion from "../src/models/Clasificacion.js";
import EntregaCampana from "../src/models/EntregaCampana.js";
import Campana from "../src/models/Campana.js";
import Donacion from "../src/models/Donacion.js";
import Recolector from "../src/models/Recolector.js";
import { serializeCampaignDeliveryForDonor } from "../src/utils/campaignDelivery.js";
import {
  buildPointAssignmentsAfterRoleChange,
  normalizeCampaignResponsibilities,
} from "../src/controllers/campana_controller.js";
import {
  consultarEntregaPunto,
  consultarEntregaGeneral,
  consultarEstadoEntregaGeneral,
  registrarEntregaGeneral,
} from "../src/controllers/entrega_campana_controller.js";
import { listarCampanasAdmin } from "../src/controllers/campana_admin_controller.js";
import { marcarEntregada } from "../src/controllers/donacion_controller.js";
import campaignRouter from "../src/routers/campana_routes.js";

const campaign = {
  _id: "campaign-1",
  assignmentVersion: 0,
  estado: "finalizada",
  activa: false,
  puntosRecoleccion: [
    {
      _id: "point-1",
      nombre: "Punto uno",
      edificioId: 16,
      nombreEdificio: "Facultad de Ingeniería",
      edificio: "16 - Facultad de Ingeniería",
      piso: "2",
      aula: "203",
      descripcion: "Entrada norte",
      direccion: "Campus principal",
      referenciasLugar: "Puerta lateral",
      telefonoContacto: "022222222",
      latitud: -0.21,
      longitud: -78.48,
      horariosAtencion: [{ diaSemana: 1, horaInicio: "08:00", horaFin: "12:00" }],
      recolectores: ["collector-1", "collector-2"],
      responsableRecolector: "collector-1",
    },
    {
      _id: "point-2",
      nombre: "Punto dos",
      recolectores: ["collector-3"],
      responsableRecolector: "collector-3",
    },
  ],
  responsablesCampana: [
    { _id: "lead-1", nombreCompleto: "Ana Responsable", cargo: "Coordinadora" },
  ],
};

const donations = [
  {
    _id: "donation-1",
    campana: "campaign-1",
    puntoRecoleccionRef: "point-1",
    clasificacionId: "classification-1",
    recolector: "collector-2",
    nombreBien: "Atún en agua",
    categoria: "Comida",
    subcategoria: "Enlatados",
    metadata: { cantidad: 4 },
    productosClasificados: [{
      categoria: "Enlatados",
      producto: "Atún",
      nombreBien: "Atún en agua",
      cantidad: 4,
    }],
    estado: "en_entrega",
  },
  {
    _id: "donation-2",
    campana: "campaign-1",
    puntoRecoleccionRef: "point-2",
    clasificacionId: "classification-2",
    recolector: "collector-3",
    nombreBien: "Atún en agua",
    categoria: "Comida",
    subcategoria: "Enlatados",
    metadata: { cantidad: 2 },
    productosClasificados: [{
      categoria: "Enlatados",
      producto: "Atún",
      nombreBien: "Atún en agua",
      cantidad: 2,
    }],
    estado: "en_entrega",
  },
];

const query = (resolve) => ({
  session() { return this; },
  lean() { return this; },
  then(onFulfilled, onRejected) {
    return Promise.resolve().then(resolve).then(onFulfilled, onRejected);
  },
});

const makeModels = ({
  campaignRecord = structuredClone(campaign),
  donationRecords = structuredClone(donations),
  existingDelivery = null,
  enabledCollector = true,
} = {}) => {
  const saved = [];
  let currentDelivery = existingDelivery;
  let transactionTail = Promise.resolve();
  const sessionFactory = async () => ({
    async withTransaction(operation) {
      const previous = transactionTail;
      let release;
      transactionTail = new Promise((resolve) => { release = resolve; });
      await previous;
      try {
        await operation();
      } finally {
        release();
      }
    },
    async endSession() {},
  });
  return {
    campaignModel: {
      findById: () => query(() => campaignRecord),
      updateOne: async () => {
        campaignRecord.assignmentVersion += 1;
        return { modifiedCount: 1 };
      },
    },
    donationModel: {
      find: () => query(() => donationRecords),
      updateMany: async (filter, update) => {
        const selected = donationRecords.filter((donation) =>
          filter._id.$in.some((id) => String(id) === String(donation._id))
          && donation.estado === filter.estado
        );
        selected.forEach((donation) => {
          donation.estado = "entregada";
          donation.historialEstados ||= [];
          donation.historialEstados.push(update.$push.historialEstados);
        });
        return { matchedCount: selected.length, modifiedCount: selected.length };
      },
    },
    deliveryModel: {
      findOne: () => query(() => currentDelivery),
      create: async ([delivery]) => {
        saved.push(delivery);
        currentDelivery = delivery;
        return [delivery];
      },
    },
    collectorModel: {
      findOne: () => query(() => enabledCollector
        ? { _id: "collector-1", nombre: "Ana", apellido: "Recolectora" }
        : null),
    },
    classificationModel: {
      find: () => query(() => [
        {
          _id: "classification-1",
          campana: "campaign-1",
          puntoRecoleccionRef: "point-1",
          nombre: "Enlatados",
        },
        {
          _id: "classification-2",
          campana: "campaign-1",
          puntoRecoleccionRef: "point-2",
          nombre: "Enlatados",
        },
      ]),
    },
    sessionFactory,
    saved,
    campaignRecord,
    donationRecords,
  };
};

const makeDelivery = (models, options = {}) =>
  createCampaignDelivery({
    campaignId: "campaign-1",
    collectorId: "collector-1",
    receptor: "Centro de acogida",
    fechaEntrega: new Date("2026-03-01T10:00:00.000Z"),
    evidencias: [{ imagenUrl: "https://images.example/evidence.jpg", imagenPublicId: "evidence-1" }],
    ...models,
    ...options,
  });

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
});

test("campaign delivery rejects a recipient phone that is not ten digits", async () => {
  const response = responseStub();

  await registrarEntregaGeneral({
    user: { _id: "507f1f77bcf86cd799439013", rol: "recolector" },
    params: { campaignId: "507f1f77bcf86cd799439011" },
    body: {
      receptor: "Centro de acogida",
      telefonoReceptor: "099 123 4567",
    },
  }, response);

  assert.equal(response.statusCode, 400);
  assert.match(response.body.msg, /exactamente 10 dígitos/);
});

test("campaign delivery rejects observations longer than 2000 characters", async () => {
  const response = responseStub();

  await registrarEntregaGeneral({
    user: { _id: "507f1f77bcf86cd799439013", rol: "recolector" },
    params: { campaignId: "507f1f77bcf86cd799439011" },
    body: {
      receptor: "Centro de acogida",
      observacion: "x".repeat(2001),
    },
  }, response);

  assert.equal(response.statusCode, 400);
  assert.match(response.body.msg, /descripción/);
});

const getReadiness = (models, options = {}) =>
  getCampaignDeliveryReadiness({
    campaign: models.campaignRecord,
    collectorId: "collector-1",
    ...models,
    ...options,
  });

test("delivery aggregates classified products and preserves donation assignment traces", () => {
  const inventory = buildDeliveryInventory(donations, campaign);

  assert.equal(inventory.products.length, 2);
  assert.equal(inventory.products[0].donacionId, "donation-1");
  assert.equal(inventory.products[0].clasificacionNombre, "Enlatados");
  assert.equal(inventory.products[0].puntoRecoleccionRef, "point-1");
  assert.equal(inventory.products[0].cantidad, 4);
  assert.deepEqual(inventory.products[0].donaciones, ["donation-1"]);
  assert.equal(inventory.products[1].cantidad, 2);
  assert.notEqual(inventory.products[0].donacionId, inventory.products[1].donacionId);
  assert.equal(inventory.traces.length, donations.length);
  assert.equal(inventory.traces[0].recolectorAsignado, "collector-2");
});

test("campaign leads require explicit names and roles without inventing defaults", () => {
  assert.deepEqual(normalizeCampaignResponsibilities([
    { nombreCompleto: "  Ana Responsable ", cargo: " Coordinadora " },
  ]), [
    { nombreCompleto: "Ana Responsable", cargo: "Coordinadora" },
  ]);
  assert.deepEqual(normalizeCampaignResponsibilities([]), []);
  assert.throws(
    () => normalizeCampaignResponsibilities([{ nombreCompleto: "Ana" }]),
    { statusCode: 400 }
  );
  assert.throws(() => normalizeCampaignResponsibilities("Ana, Coordinadora"), {
    statusCode: 400,
  });
});

test("point roles keep one principal and assign all other collectors as support", () => {
  const point = {
    _id: "point-1",
    recolectores: ["collector-1", "collector-2", "collector-3"],
    responsableRecolector: "collector-1",
  };
  const promoted = buildPointAssignmentsAfterRoleChange(
    [point],
    "collector-2",
    "point-1",
    "principal"
  );
  assert.equal(promoted[0].responsableRecolector, "collector-2");
  assert.deepEqual(promoted[0].recolectores, point.recolectores);

  const support = buildPointAssignmentsAfterRoleChange(
    promoted,
    "collector-3",
    "point-1",
    "apoyo"
  );
  assert.equal(support[0].responsableRecolector, "collector-2");
  assert.deepEqual(support[0].recolectores, point.recolectores);
});

test("replacing a collector preserves the point role and leaves the old collector unassigned", () => {
  const point = {
    _id: "point-1",
    recolectores: ["collector-1", "collector-2"],
    responsableRecolector: "collector-1",
  };
  const replaced = buildPointAssignmentsAfterRoleChange(
    [point],
    "collector-3",
    "point-1",
    null,
    "collector-2"
  );

  assert.deepEqual(replaced[0].recolectores, ["collector-1", "collector-3"]);
  assert.equal(replaced[0].responsableRecolector, "collector-1");
  assert.throws(
    () => buildPointAssignmentsAfterRoleChange(
      [point],
      "collector-3",
      "point-1",
      null,
      "collector-missing"
    ),
    { statusCode: 409 }
  );
});

test("the stored principal remains authorized when legacy point data omits it from recolectores", () => {
  const legacyCampaign = {
    puntosRecoleccion: [{
      _id: "point-legacy",
      responsableRecolector: "collector-1",
      recolectores: ["collector-2"],
    }],
  };
  assert.equal(
    findCampaignPrincipalPoint(legacyCampaign, "collector-1")._id,
    "point-legacy"
  );
});

test("a point cannot assign support without a principal or remove its only principal", () => {
  assert.throws(
    () => buildPointAssignmentsAfterRoleChange(
      [{ _id: "point-1", recolectores: [], responsableRecolector: null }],
      "collector-1",
      "point-1",
      "apoyo"
    ),
    { statusCode: 409 }
  );
  assert.throws(
    () => buildPointAssignmentsAfterRoleChange(
      [{
        _id: "point-1",
        recolectores: ["collector-1"],
        responsableRecolector: "collector-1",
      }],
      "collector-1",
      "point-1",
      "apoyo"
    ),
    { statusCode: 409 }
  );
});

test("a point principal registers one campaign-wide delivery without changing assignments", async () => {
  const models = makeModels();
  const delivery = await makeDelivery(models, {
    recibeIdentificacion: "1234567890",
    recibeInstitucion: "Centro de acogida",
    observacion: "Entrega recibida conforme",
  });

  assert.equal(delivery.recolectorPrincipal, "collector-1");
  assert.equal(delivery.puntoRecoleccionRef, "point-1");
  assert.equal(delivery.donaciones.length, 2);
  assert.equal(delivery.productos.length, 2);
  assert.equal(delivery.productos[0].donacionId, "donation-1");
  assert.equal(delivery.clasificaciones.length, 2);
  assert.equal(delivery.productos[0].cantidad, 4);
  assert.equal(delivery.recibeIdentificacion, "1234567890");
  assert.equal(delivery.recibeInstitucion, "Centro de acogida");
  assert.equal(delivery.observacion, "Entrega recibida conforme");
  assert.equal(delivery.productos[0].categoria, "Enlatados");
  assert.equal(delivery.productos[0].subcategoria, "Atún");
  assert.match(delivery.descripcionBienes, /Enlatados \/ Atún \/ Atún en agua: 4 unidades/);
  assert.equal(delivery.responsablesCampana[0].responsableCampanaRef, "lead-1");
  assert.deepEqual(
    delivery.donaciones.map((trace) => trace.recolectorAsignado),
    ["collector-2", "collector-3"]
  );
  assert.equal(models.saved.length, 1);
  assert.ok(models.donationRecords.every((donation) => donation.estado === "entregada"));
  assert.equal(models.campaignRecord.assignmentVersion, 1);
});

test("a point delivery is scoped to its point and leaves other donations untouched", async () => {
  const activeCampaign = {
    ...structuredClone(campaign),
    estado: "activa",
    activa: true,
    fechaInicio: new Date("2026-01-01T00:00:00.000Z"),
    fechaFin: new Date("2099-12-31T00:00:00.000Z"),
  };
  const models = makeModels({ campaignRecord: activeCampaign });
  const readiness = await getReadiness(models, { pointId: "point-1" });
  assert.equal(readiness.campanaFinalizada, false);
  assert.equal(readiness.puedeRegistrarEntrega, true);
  assert.equal(readiness.totalDonaciones, 1);
  assert.equal(readiness.donations[0]._id, "donation-1");

  const delivery = await makeDelivery(models, { pointId: "point-1" });

  assert.equal(delivery.tipoEntrega, "punto");
  assert.equal(delivery.puntoRecoleccionRef, "point-1");
  assert.equal(delivery.puntoRecoleccionNombre, "Punto uno");
  assert.equal(delivery.puntoRecoleccionDatos.edificioId, 16);
  assert.equal(delivery.puntoRecoleccionDatos.nombre, "Punto uno");
  assert.equal(delivery.puntoRecoleccionDatos.aula, "203");
  assert.deepEqual(delivery.donaciones.map((trace) => trace.donacion), ["donation-1"]);
  assert.deepEqual(delivery.evidencias.map((evidence) => evidence.imagenPublicId), ["evidence-1"]);
  assert.equal(delivery.productos.length, 1);
  assert.equal(models.donationRecords[0].estado, "entregada");
  assert.equal(models.donationRecords[1].estado, "en_entrega");
  assert.equal(
    models.donationRecords[0].historialEstados[0].observaciones,
    "Entrega de punto de recolección"
  );
  assert.equal(models.donationRecords[1].historialEstados, undefined);
  assert.equal(models.campaignRecord.estado, "activa");
});

test("the point POST endpoint registers its delivery before the campaign ends", async (t) => {
  const originals = {
    findCampaign: Campana.findById,
    updateCampaign: Campana.updateOne,
    findDonations: Donacion.find,
    updateDonations: Donacion.updateMany,
    findDelivery: EntregaCampana.findOne,
    createDelivery: EntregaCampana.create,
    findCollector: Recolector.findOne,
    findClassifications: Clasificacion.find,
    startSession: mongoose.startSession,
  };
  const activeCampaign = {
    ...structuredClone(campaign),
    _id: "507f1f77bcf86cd799439011",
    estado: "activa",
    activa: true,
    fechaInicio: new Date("2026-01-01T00:00:00.000Z"),
    fechaFin: new Date("2099-12-31T00:00:00.000Z"),
    puntosRecoleccion: campaign.puntosRecoleccion.map((point, index) => index === 0
      ? {
          ...point,
          _id: "507f1f77bcf86cd799439012",
          recolectores: ["507f1f77bcf86cd799439013", "collector-2"],
          responsableRecolector: "507f1f77bcf86cd799439013",
        }
      : point),
  };
  const donationRecords = structuredClone(donations).map((donation, index) =>
    index === 0
      ? {
          ...donation,
          campana: activeCampaign._id,
          puntoRecoleccionRef: "507f1f77bcf86cd799439012",
          clasificacionId: "507f1f77bcf86cd799439014",
        }
      : donation
  );
  const saved = [];
  const queryResult = (value) => ({
    select() { return this; },
    session() { return this; },
    lean() { return this; },
    then(resolve, reject) {
      return Promise.resolve(value).then(resolve, reject);
    },
  });
  Campana.findById = () => ({
    select() { return this; },
    lean: async () => activeCampaign,
    session() { return this; },
    then(resolve, reject) {
      return Promise.resolve(activeCampaign).then(resolve, reject);
    },
  });
  Campana.updateOne = async () => ({ modifiedCount: 1 });
  Donacion.find = () => queryResult(donationRecords);
  Donacion.updateMany = async (filter) => {
    const selected = donationRecords.filter((donation) =>
      filter._id.$in.some((id) => String(id) === String(donation._id))
      && donation.estado === filter.estado
    );
    selected.forEach((donation) => { donation.estado = "entregada"; });
    return { modifiedCount: selected.length };
  };
  EntregaCampana.findOne = () => queryResult(null);
  EntregaCampana.create = async ([record]) => {
    saved.push(record);
    return [record];
  };
  Recolector.findOne = () => queryResult({
    _id: "507f1f77bcf86cd799439013",
    nombre: "Ana",
    apellido: "Recolectora",
  });
  Clasificacion.find = () => queryResult([
    {
      _id: "507f1f77bcf86cd799439014",
      campana: activeCampaign._id,
      puntoRecoleccionRef: "507f1f77bcf86cd799439012",
      nombre: "Enlatados",
    },
  ]);
  mongoose.startSession = async () => ({
    async withTransaction(operation) { await operation(); },
    async endSession() {},
  });
  t.after(() => {
    Campana.findById = originals.findCampaign;
    Campana.updateOne = originals.updateCampaign;
    Donacion.find = originals.findDonations;
    Donacion.updateMany = originals.updateDonations;
    EntregaCampana.findOne = originals.findDelivery;
    EntregaCampana.create = originals.createDelivery;
    Recolector.findOne = originals.findCollector;
    Clasificacion.find = originals.findClassifications;
    mongoose.startSession = originals.startSession;
  });
  const response = responseStub();

  await registrarEntregaGeneral({
    user: { _id: "507f1f77bcf86cd799439013", rol: "recolector" },
    params: {
      campaignId: "507f1f77bcf86cd799439011",
      pointId: "507f1f77bcf86cd799439012",
    },
    body: { receptor: "Centro de acogida" },
  }, response);

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.entregaPunto.tipoEntrega, "punto");
  assert.equal(response.body.entregaPunto.puntoRecoleccion.aula, "203");
  assert.equal(saved[0].donaciones.length, 1);
  assert.equal(donationRecords[0].estado, "entregada");
  assert.equal(donationRecords[1].estado, "en_entrega");
});

test("delivery keeps repeated donation names as separate rows and totals by classification ID", () => {
  const repeatedDonations = [
    { ...donations[0], clasificacionId: "classification-1" },
    { ...donations[1], clasificacionId: "classification-1" },
  ];
  const inventory = buildDeliveryInventory(
    repeatedDonations,
    campaign,
    [{ _id: "classification-1", nombre: "Alimentos" }]
  );

  assert.equal(inventory.products.length, 2);
  assert.deepEqual(inventory.products.map((item) => item.donacionId), [
    "donation-1",
    "donation-2",
  ]);
  assert.deepEqual(inventory.products.map((item) => item.nombreBien), [
    "Atún en agua",
    "Atún en agua",
  ]);
  assert.deepEqual(inventory.products.map((item) => item.cantidad), [4, 2]);
  assert.deepEqual(inventory.classifications, [{
    clasificacionId: "classification-1",
    nombre: "Alimentos",
    cantidadTotal: 6,
    donacionesSinCantidad: 0,
    totalDonaciones: 2,
  }]);
});

test("campaign goods description derives from classified inventory", () => {
  assert.equal(
    buildDeliveryGoodsDescription([{
      categoria: "Enlatados",
      subcategoria: "Atún",
      nombreBien: "Atún en agua",
      cantidad: 10,
      donacionesSinCantidad: 1,
    }]),
    "Enlatados / Atún / Atún en agua: 10 unidades; 1 donación(es) sin cantidad registrada"
  );
});

test("a secondary collector cannot register the general delivery", async () => {
  const models = makeModels();
  await assert.rejects(
    makeDelivery(models, { collectorId: "collector-2" }),
    { statusCode: 403 }
  );
  assert.equal(models.saved.length, 0);
});

test("concurrent delivery requests cannot create two records for one campaign", async () => {
  const models = makeModels();
  const results = await Promise.allSettled([
    makeDelivery(models),
    makeDelivery(models),
  ]);

  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal(models.saved.length, 1);
});

test("delivery requires at least one donation and every donation in en_entrega", async () => {
  await assert.rejects(
    makeDelivery(makeModels({ donationRecords: [] })),
    { statusCode: 409, message: "La campaña no tiene donaciones para entregar" }
  );

  const pending = structuredClone(donations);
  pending[1].estado = "clasificada";
  await assert.rejects(
    makeDelivery(makeModels({ donationRecords: pending })),
    { statusCode: 409, message: /debe estar en "en_entrega"/ }
  );

  const withoutClassification = structuredClone(donations);
  withoutClassification[0].clasificacionId = null;
  await assert.rejects(
    makeDelivery(makeModels({ donationRecords: withoutClassification })),
    { statusCode: 409, message: /no tiene una clasificación asociada/ }
  );
});

test("delivery is not reported as saved when any donation update fails", async () => {
  const models = makeModels();
  models.donationModel.updateMany = async () => ({
    matchedCount: 1,
    modifiedCount: 1,
  });
  await assert.rejects(
    makeDelivery(models),
    { statusCode: 409, message: /No se pudieron actualizar todas las donaciones/ }
  );
  assert.equal(models.saved.length, 0);
});

test("individual delivery is blocked once a finalized campaign is ready for general delivery", async () => {
  const originals = {
    findDonation: Donacion.findById,
    countDonations: Donacion.countDocuments,
    findCampaign: Campana.findById,
  };
  const donationId = "507f1f77bcf86cd799439011";
  const campaignId = "507f1f77bcf86cd799439012";
  const collectorId = "507f1f77bcf86cd799439013";
  Donacion.findById = () => ({
    select() {
      return this;
    },
    then(resolve) {
      return Promise.resolve({
        _id: donationId,
        tipo: "fisica",
        recolector: collectorId,
        estado: "en_entrega",
        campana: campaignId,
        entregas: [],
      }).then(resolve);
    },
  });
  Donacion.countDocuments = async (filter) =>
    filter.estado === undefined ? 2 : 0;
  Campana.findById = () => ({
    select() {
      return this;
    },
    lean: async () => ({
      _id: campaignId,
      estado: "finalizada",
      activa: false,
    }),
  });
  const response = responseStub();

  try {
    await marcarEntregada(
      {
        user: { _id: collectorId, rol: "recolector" },
        params: { id: donationId },
        body: {
          nombresReceptor: "Ana",
          apellidosReceptor: "Ejemplo",
          telefonoReceptor: "0991234567",
          cargoReceptor: "Coordinadora",
          descripcionBienes: "Recepción de donaciones de campaña",
        },
        files: { imagen: { name: "evidencia.jpg" } },
        get: () => "delivery-idempotency-key",
      },
      response
    );
    assert.equal(response.statusCode, 409);
    assert.match(response.body.msg, /entrega general de campaña/);
  } finally {
    Donacion.findById = originals.findDonation;
    Donacion.countDocuments = originals.countDonations;
    Campana.findById = originals.findCampaign;
  }
});

test("delivery readiness reports principal and all donations ready using POST rules", async () => {
  const readiness = await getReadiness(makeModels());

  assert.equal(readiness.esRecolectorPrincipal, true);
  assert.equal(readiness.campanaFinalizada, true);
  assert.equal(readiness.todasEnEntrega, true);
  assert.equal(readiness.totalDonaciones, 2);
  assert.equal(readiness.donacionesPendientes, 0);
  assert.equal(readiness.entregaRegistrada, false);
  assert.equal(readiness.puedeRegistrarEntrega, true);
});

test("the sole assigned collector is the campaign principal when no explicit principal is stored", async () => {
  const campaignRecord = {
    ...structuredClone(campaign),
    puntosRecoleccion: [{
      _id: "point-1",
      recolectores: ["collector-1"],
      responsableRecolector: null,
    }],
  };
  const models = makeModels({
    campaignRecord,
    donationRecords: [{
      ...structuredClone(donations[0]),
      puntoRecoleccionRef: "point-1",
      estado: "en_entrega",
    }],
  });
  const readiness = await getReadiness(models);

  assert.equal(readiness.esRecolectorPrincipal, true);
  assert.equal(readiness.puedeRegistrarEntrega, true);
});

test("a single collector is not inferred as principal when multiple collectors are assigned", async () => {
  const campaignRecord = {
    ...structuredClone(campaign),
    puntosRecoleccion: [{
      _id: "point-1",
      recolectores: ["collector-1", "collector-2"],
      responsableRecolector: null,
    }],
  };
  const readiness = await getReadiness(makeModels({ campaignRecord }));

  assert.equal(readiness.esRecolectorPrincipal, false);
  assert.equal(readiness.puedeRegistrarEntrega, false);
});

test("delivery state endpoint allows the sole assigned collector to register a completed campaign delivery", async (t) => {
  const originals = {
    findCampaign: Campana.findById,
    findCollector: Recolector.findOne,
    findDelivery: EntregaCampana.findOne,
    findDonations: Donacion.find,
  };
  const campaignId = "507f1f77bcf86cd799439011";
  const collectorId = "507f1f77bcf86cd799439012";
  const campaignRecord = {
    _id: campaignId,
    estado: "finalizada",
    activa: false,
    puntosRecoleccion: [{
      _id: "507f1f77bcf86cd799439013",
      recolectores: [collectorId],
      responsableRecolector: null,
    }],
  };
  Campana.findById = () => ({
    select() { return this; },
    lean: async () => campaignRecord,
  });
  Recolector.findOne = () => query(() => ({ _id: collectorId }));
  EntregaCampana.findOne = () => query(() => null);
  Donacion.find = () => query(() => [{
    _id: "507f1f77bcf86cd799439014",
    estado: "en_entrega",
    clasificacionId: "507f1f77bcf86cd799439015",
  }]);
  const response = responseStub();
  t.after(() => {
    Campana.findById = originals.findCampaign;
    Recolector.findOne = originals.findCollector;
    EntregaCampana.findOne = originals.findDelivery;
    Donacion.find = originals.findDonations;
  });

  await consultarEstadoEntregaGeneral({
    user: { _id: collectorId, rol: "recolector" },
    params: { campaignId },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, {
    campanaId: campaignId,
    puedeRegistrarEntrega: true,
    puedeEntregar: true,
    esRecolectorPrincipal: true,
    campanaFinalizada: true,
    todasEnEntrega: true,
    totalDonaciones: 1,
    donacionesPendientes: 0,
    donacionesSinClasificacion: 0,
    entregaRegistrada: false,
    motivos: [],
  });
});

test("campaign delivery requires a finalized campaign even when all donations are ready", async () => {
  const models = makeModels({
    campaignRecord: {
      ...structuredClone(campaign),
      estado: "activa",
      activa: true,
      fechaFin: "2099-12-31T00:00:00.000Z",
    },
  });
  const readiness = await getReadiness(models);

  assert.equal(readiness.campanaFinalizada, false);
  assert.equal(readiness.todasEnEntrega, true);
  assert.equal(readiness.puedeRegistrarEntrega, false);
  await assert.rejects(makeDelivery(models), {
    statusCode: 409,
    message: "La campaña todavía no ha finalizado",
  });
});

test("delivery readiness blocks missing donations, pending donations and existing deliveries", async () => {
  const empty = await getReadiness(makeModels({ donationRecords: [] }));
  assert.equal(empty.todasEnEntrega, false);
  assert.equal(empty.totalDonaciones, 0);
  assert.equal(empty.puedeRegistrarEntrega, false);

  const pendingDonations = structuredClone(donations);
  pendingDonations[1].estado = "clasificada";
  const pending = await getReadiness(makeModels({ donationRecords: pendingDonations }));
  assert.equal(pending.todasEnEntrega, false);
  assert.equal(pending.donacionesPendientes, 1);
  assert.equal(pending.puedeRegistrarEntrega, false);

  const missingClassification = structuredClone(donations);
  missingClassification[0].clasificacionId = null;
  const classificationReadiness = await getReadiness(
    makeModels({ donationRecords: missingClassification })
  );
  assert.equal(classificationReadiness.donacionesSinClasificacion, 1);
  assert.equal(classificationReadiness.puedeRegistrarEntrega, false);

  const registered = await getReadiness(
    makeModels({ existingDelivery: { _id: "delivery-existing" } })
  );
  assert.equal(registered.entregaRegistrada, true);
  assert.equal(registered.puedeRegistrarEntrega, false);
});

test("delivery readiness denies secondary and disabled collectors", async () => {
  const models = makeModels();
  const secondary = await getReadiness(models, { collectorId: "collector-2" });
  assert.equal(secondary.esRecolectorPrincipal, false);
  assert.equal(secondary.puedeRegistrarEntrega, false);

  const disabled = await getReadiness(makeModels({ enabledCollector: false }));
  assert.equal(disabled.recolectorHabilitado, false);
  assert.equal(disabled.puedeRegistrarEntrega, false);
});

test("delivery rejects existing records and disabled principals", async () => {
  await assert.rejects(
    makeDelivery(makeModels({ existingDelivery: { _id: "delivery-existing" } })),
    { statusCode: 409, message: "La entrega general de esta campaña ya fue registrada" }
  );
  await assert.rejects(
    makeDelivery(makeModels({ enabledCollector: false })),
    { statusCode: 403, message: "El recolector principal no está habilitado" }
  );
});

test("delivery records are unique per campaign-wide report or per point", () => {
  const indexes = EntregaCampana.schema.indexes();
  assert.ok(
    indexes.some(([keys, options]) =>
      keys.campana === 1
      && options.unique === true
      && options.partialFilterExpression?.tipoEntrega === "general"
    )
  );
  assert.ok(
    indexes.some(([keys, options]) =>
      keys.campana === 1
      && keys.puntoRecoleccionRef === 1
      && options.unique === true
      && options.partialFilterExpression?.tipoEntrega === "punto"
    )
  );
});

test("classification records are unique per campaign, point, and normalized name", () => {
  assert.ok(
    Clasificacion.schema.indexes().some(([keys, options]) =>
      keys.campana === 1
      && keys.puntoRecoleccionRef === 1
      && keys.nombreClave === 1
      && options.unique === true
    )
  );
});

test("delivery read endpoint returns the full record to its principal and admins", async () => {
  const originalFindOne = EntregaCampana.findOne;
  const originalDonationExists = Donacion.exists;
  const delivery = {
    _id: "delivery-1",
    campana: { _id: "campaign-1", nombre: "Campaña de invierno" },
    receptor: "Centro de acogida",
    nombresReceptor: "Nombre",
    apellidosReceptor: "Ficticio",
    fechaEntrega: new Date("2026-11-23T12:00:00.000Z"),
    recibeIdentificacion: "1234567890",
    recibeInstitucion: "Centro de acogida",
    observacion: "Entrega recibida conforme",
    recolectorPrincipal: {
      _id: "collector-1",
      nombre: "Ana",
      apellido: "Recolectora",
    },
    donaciones: [{ donacion: "donation-1" }],
    clasificaciones: [{
      clasificacionId: "classification-1",
      nombre: "Alimentos",
      cantidadTotal: 6,
    }],
    productos: [
      {
        donacionId: "donation-1",
        clasificacionId: "classification-1",
        nombreBien: "Atún en agua",
        cantidad: 4,
      },
      {
        donacionId: "donation-2",
        clasificacionId: "classification-1",
        nombreBien: "Atún en agua",
        cantidad: 2,
      },
    ],
  };
  EntregaCampana.findOne = () => ({
    populate() {
      return this;
    },
    lean: async () => delivery,
  });
  Donacion.exists = async (filter) => {
    assert.deepEqual(filter, {
      _id: { $in: ["donation-1"] },
      campana: "507f1f77bcf86cd799439012",
      donante: "donor-1",
    });
    return { _id: "donation-1" };
  };
  const response = responseStub();
  const campaignId = "507f1f77bcf86cd799439012";

  try {
    await consultarEntregaGeneral(
      { user: { _id: "collector-1", rol: "recolector" }, params: { campaignId } },
      response
    );
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.entrega.entregadoPor, "Ana Recolectora");
    assert.equal(response.body.entrega.recibeIdentificacion, "1234567890");
    assert.equal(response.body.entrega.recibeInstitucion, "Centro de acogida");
    assert.equal(response.body.entrega.recibeNombre, "Nombre Ficticio");
    assert.equal(response.body.entrega.fecha.toISOString(), "2026-11-23T12:00:00.000Z");
    assert.equal(response.body.entrega.observacion, "Entrega recibida conforme");
    assert.deepEqual(response.body.campana, {
      id: "campaign-1",
      nombre: "Campaña de invierno",
    });
    assert.deepEqual(response.body.tablas[0], {
      clasificacion: "Alimentos",
      filas: [
        { producto: "Atún en agua", cantidad: 4 },
        { producto: "Atún en agua", cantidad: 2 },
      ],
      total: 6,
    });
    assert.deepEqual(
      response.body.tablas[0].filas.map((item) => item.producto),
      ["Atún en agua", "Atún en agua"]
    );
    const forbiddenResponse = responseStub();
    await consultarEntregaGeneral(
      {
        user: { _id: "collector-2", rol: "recolector" },
        params: { campaignId },
      },
      forbiddenResponse
    );
    assert.equal(forbiddenResponse.statusCode, 403);

    const donorResponse = responseStub();
    await consultarEntregaGeneral({
      user: { _id: "donor-1", rol: "donante" },
      params: { campanaId: campaignId },
    }, donorResponse);
    assert.equal(donorResponse.statusCode, 200);
    assert.deepEqual(donorResponse.body.entregaGeneral, {
      recibeNombre: "Nombre Ficticio",
      recibeIdentificacion: "1234567890",
      recibeInstitucion: "Centro de acogida",
      fecha: new Date("2026-11-23T12:00:00.000Z"),
      fechaEntrega: new Date("2026-11-23T12:00:00.000Z"),
      observacion: "Entrega recibida conforme",
      entregadoPor: "Ana Recolectora",
    });
    assert.deepEqual(donorResponse.body.campana, {
      id: "campaign-1",
      nombre: "Campaña de invierno",
    });

    Donacion.exists = async () => null;
    const unrelatedDonorResponse = responseStub();
    await consultarEntregaGeneral({
      user: { _id: "donor-2", rol: "donante" },
      params: { campanaId: campaignId },
    }, unrelatedDonorResponse);
    assert.equal(unrelatedDonorResponse.statusCode, 403);
  } finally {
    EntregaCampana.findOne = originalFindOne;
    Donacion.exists = originalDonationExists;
  }
});

test("campaign delivery GET route allows donors to reach the ownership-checked controller", () => {
  const deliveryRoute = campaignRouter.stack.find(
    (layer) => layer.route?.path === "/:campanaId/entrega"
      && layer.route.methods.get
  );
  assert.ok(deliveryRoute);
  assert.equal(deliveryRoute.route.stack.at(-1).name, "consultarEntregaGeneral");
  assert.equal(deliveryRoute.route.stack.length, 3);
  const pointDeliveryRoute = campaignRouter.stack.find(
    (layer) => layer.route?.path === "/:campaignId/puntos/:pointId/entrega"
      && layer.route.methods.get
  );
  assert.ok(pointDeliveryRoute);
  assert.equal(
    pointDeliveryRoute.route.stack.at(-1).name,
    "consultarEntregaPunto"
  );
});

test("point delivery GET preserves receiver, point snapshot, inventory, and evidence for the PDF payload", async (t) => {
  const originals = {
    findCampaign: Campana.findById,
    findDelivery: EntregaCampana.findOne,
  };
  const campaignId = "507f1f77bcf86cd799439011";
  const pointId = "507f1f77bcf86cd799439012";
  const collectorId = "507f1f77bcf86cd799439013";
  const point = {
    _id: pointId,
    nombre: "Punto uno",
    responsableRecolector: collectorId,
    recolectores: [collectorId],
  };
  const pointSnapshot = {
    nombre: "Punto uno",
    edificioId: 16,
    nombreEdificio: "Facultad de Ingeniería",
    edificio: "16 - Facultad de Ingeniería",
    piso: "2",
    aula: "203",
    horariosAtencion: [{ diaSemana: 1, horaInicio: "08:00", horaFin: "12:00" }],
    descripcion: "Entrada norte",
    estado: "activo",
    direccion: "Campus principal",
    referenciasLugar: "Puerta lateral",
    telefonoContacto: "022222222",
    latitud: -0.21,
    longitud: -78.48,
  };
  let deliveryFilter;
  Campana.findById = () => ({
    select() {
      return this;
    },
    lean: async () => ({ _id: campaignId, nombre: "Campaña", puntosRecoleccion: [point] }),
  });
  EntregaCampana.findOne = (filter) => {
    deliveryFilter = filter;
    return {
      populate() {
        return this;
      },
      lean: async () => ({
        _id: "delivery-point-1",
        tipoEntrega: "punto",
        campana: campaignId,
        puntoRecoleccionRef: pointId,
        puntoRecoleccionDatos: pointSnapshot,
        receptor: "Centro de acogida",
        nombresReceptor: "Nombre",
        apellidosReceptor: "Ficticio",
        telefonoReceptor: "0999999999",
        cargoReceptor: "Coordinadora",
        descripcionBienes: "Alimentos",
        fechaEntrega: new Date("2026-03-01T10:00:00.000Z"),
        evidencias: [{
          imagenUrl: "https://images.example/point.jpg",
          imagenPublicId: "private-id",
          fecha: new Date("2026-03-01T10:00:00.000Z"),
        }],
        productos: [{ nombreBien: "Atún", cantidad: 4 }],
        donaciones: [{ donacion: "donation-point-1" }],
      }),
    };
  };
  const response = responseStub();
  t.after(() => {
    Campana.findById = originals.findCampaign;
    EntregaCampana.findOne = originals.findDelivery;
  });

  await consultarEntregaPunto({
    user: { _id: collectorId, rol: "recolector" },
    params: { campaignId, pointId },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(deliveryFilter, {
    campana: campaignId,
    puntoRecoleccionRef: pointId,
    tipoEntrega: { $in: ["punto", "general", null] },
  });
  assert.equal(response.body.tipoEntrega, "punto");
  assert.equal(response.body.puntoRecoleccion.edificioId, 16);
  assert.equal(response.body.puntoRecoleccion.aula, "203");
  assert.equal(response.body.puntoRecoleccion.horariosAtencion[0].horaInicio, "08:00");
  assert.equal(response.body.entrega.nombresReceptor, "Nombre");
  assert.equal(response.body.entrega.apellidosReceptor, "Ficticio");
  assert.equal(response.body.entrega.telefonoReceptor, "0999999999");
  assert.equal(response.body.entrega.cargoReceptor, "Coordinadora");
  assert.equal(response.body.entrega.descripcionBienes, "Alimentos");
  assert.equal(response.body.productos[0].nombreBien, "Atún");
  assert.equal(response.body.evidencias[0].imagenUrl, "https://images.example/point.jpg");
  assert.equal(response.body.evidencias[0].imagenPublicId, undefined);
});

test("admin campaign list exposes whether a general delivery is registered", async () => {
  const originals = {
    findCampaigns: Campana.find,
    countDonations: Donacion.aggregate,
    findDeliveries: EntregaCampana.find,
  };
  const campaignId = "507f1f77bcf86cd799439011";
  Campana.find = () => ({
    sort() {
      return this;
    },
    lean: async () => [{
      _id: campaignId,
      estado: "finalizada",
      activa: false,
      fechaInicio: new Date("2026-01-01T00:00:00.000Z"),
      puntosRecoleccion: [],
    }],
  });
  Donacion.aggregate = async () => [];
  EntregaCampana.find = () => ({
    select() {
      return this;
    },
    lean: async () => [{ _id: "delivery-1", campana: campaignId }],
  });
  const response = responseStub();

  try {
    await listarCampanasAdmin({}, response);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.campanas[0].entregaRegistrada, true);
    assert.equal(response.body.campanas[0].entregaGeneralId, "delivery-1");
  } finally {
    Campana.find = originals.findCampaigns;
    Donacion.aggregate = originals.countDonations;
    EntregaCampana.find = originals.findDeliveries;
  }
});

test("donor delivery serialization omits consolidated products and donation trace", () => {
  const delivery = {
    _id: "delivery-1",
    campana: "campaign-1",
    receptor: "Centro",
    fechaEntrega: new Date("2026-03-01T10:00:00.000Z"),
    responsablesCampana: [{ nombreCompleto: "Ana Responsable", cargo: "Coordinadora" }],
    evidencias: [{ imagenUrl: "https://images.example/evidence.jpg", imagenPublicId: "secret-id" }],
    productos: [{ nombreBien: "Alimentos", cantidad: 20 }],
    donaciones: [{ donacion: "donation-1", recolectorAsignado: "collector-1" }],
  };
  const response = serializeCampaignDeliveryForDonor(delivery);

  assert.equal(response.registrada, true);
  assert.equal(response.responsablesCampana[0].cargo, "Coordinadora");
  assert.equal(response.evidencias[0].imagenUrl, "https://images.example/evidence.jpg");
  assert.equal("productos" in response, false);
  assert.equal("donaciones" in response, false);
  assert.equal("imagenPublicId" in response.evidencias[0], false);
});

test("donor receives a controlled response while the campaign delivery is absent", () => {
  assert.deepEqual(serializeCampaignDeliveryForDonor(null), {
    registrada: false,
    mensaje: "La donación no está asociada a una campaña",
  });
  assert.deepEqual(serializeCampaignDeliveryForDonor(null, "campaign-1"), {
    registrada: false,
    mensaje: "La entrega general de esta campaña aún no ha sido registrada",
  });
});
