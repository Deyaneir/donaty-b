import assert from "node:assert/strict";
import test from "node:test";
import Admin from "../src/models/Admin.js";
import Campana from "../src/models/Campana.js";
import ChatConversation from "../src/models/ChatConversation.js";
import ChatMessage from "../src/models/ChatMessage.js";
import Recolector from "../src/models/Recolector.js";
import { openAdminCollectorConversation } from "../src/controllers/chat_controller.js";

const adminId = "aaaaaaaaaaaaaaaaaaaaaaaa";
const collectorId = "bbbbbbbbbbbbbbbbbbbbbbbb";
const campaignId = "cccccccccccccccccccccccc";
const firstPointId = "dddddddddddddddddddddddd";
const secondPointId = "eeeeeeeeeeeeeeeeeeeeeeee";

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

const query = (document) => ({
  select() { return this; },
  lean: async () => document,
});

test("same campaign and point reuse a room; different context creates a new room", async (t) => {
  const admin = {
    _id: adminId,
    nombre: "Admin",
    apellido: "Uno",
    rol: "admin",
  };
  const collector = {
    _id: collectorId,
    nombre: "Recolector",
    apellido: "Uno",
    rol: "recolector",
    status: true,
    aprobado: true,
    confirmEmail: true,
  };
  const campaign = {
    _id: campaignId,
    nombre: "Campaña",
    puntosRecoleccion: [
      {
        _id: firstPointId,
        responsableRecolector: collectorId,
        recolectores: [],
      },
      {
        _id: secondPointId,
        responsableRecolector: collectorId,
        recolectores: [],
      },
    ],
  };
  const storedRooms = new Map();
  const upsertCalls = [];
  t.mock.method(Admin, "findById", () => query(admin));
  t.mock.method(Recolector, "findById", () => query(collector));
  t.mock.method(Campana, "findById", () => query(campaign));
  t.mock.method(ChatConversation, "findOneAndUpdate", async (filter, update) => {
    upsertCalls.push(filter);
    if (!storedRooms.has(filter.room)) {
      storedRooms.set(filter.room, {
        room: filter.room,
        ...update.$setOnInsert,
      });
    }
    return storedRooms.get(filter.room);
  });
  t.mock.method(ChatMessage, "findOne", () => ({
    sort() { return this; },
    lean: async () => null,
  }));
  t.mock.method(ChatMessage, "countDocuments", async () => 0);

  const open = async (pointId) => {
    const response = responseStub();
    await openAdminCollectorConversation({
      user: admin,
      params: { collectorId },
      body: { campaignId, pointId },
    }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.conversacion.roomId, response.body.conversacion.id);
    assert.equal(response.body.conversacion.campaignId, campaignId);
    assert.equal(response.body.conversacion.pointId, pointId);
    return response.body.conversacion.roomId;
  };

  const firstRoom = await open(firstPointId);
  const reopenedRoom = await open(firstPointId);
  const secondRoom = await open(secondPointId);

  assert.equal(firstRoom, reopenedRoom);
  assert.notEqual(firstRoom, secondRoom);
  assert.equal(storedRooms.size, 2);
  assert.equal(upsertCalls.length, 3);
});

test("direct chat requires campaign and point context", async () => {
  const response = responseStub();
  await openAdminCollectorConversation({
    user: { _id: adminId, rol: "admin" },
    params: { collectorId },
    body: {},
  }, response);

  assert.equal(response.statusCode, 400);
  assert.match(response.body.msg, /campaignId y pointId son obligatorios/);
});
