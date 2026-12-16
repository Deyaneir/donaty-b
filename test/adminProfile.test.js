import assert from "node:assert/strict";
import test from "node:test";
import Admin from "../src/models/Admin.js";
import {
  actualizarPerfilAdmin,
  perfilAdmin,
} from "../src/controllers/admin_controller.js";

const adminId = "507f1f77bcf86cd799439011";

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

const mockAdmin = (t, admin) => {
  t.mock.method(Admin, "findById", () => ({
    select: async () => admin,
  }));
};

test("admin profile accepts repeated partial updates to university and birth date", async (t) => {
  let saveCount = 0;
  const admin = {
    nombre: "Ada",
    apellido: "Lovelace",
    direccion: "",
    telefono: "",
    email: "ada@epn.edu.ec",
    universidad: "",
    fechaNacimiento: null,
    async save() {
      saveCount += 1;
    },
    toObject() {
      return {
        nombre: this.nombre,
        apellido: this.apellido,
        direccion: this.direccion,
        telefono: this.telefono,
        email: this.email,
        universidad: this.universidad,
        fechaNacimiento: this.fechaNacimiento,
      };
    },
  };
  mockAdmin(t, admin);

  const universityResponse = responseStub();
  await actualizarPerfilAdmin({
    params: { id: adminId },
    body: { universidad: "  Escuela Politécnica Nacional  " },
  }, universityResponse);
  assert.equal(universityResponse.statusCode, 200);
  assert.equal(admin.universidad, "Escuela Politécnica Nacional");
  assert.equal(admin.fechaNacimiento, null);

  const birthDateResponse = responseStub();
  await actualizarPerfilAdmin({
    params: { id: adminId },
    body: { fechaNacimiento: "2000-02-29" },
  }, birthDateResponse);
  assert.equal(birthDateResponse.statusCode, 200);
  assert.equal(admin.universidad, "Escuela Politécnica Nacional");
  assert.equal(admin.fechaNacimiento.toISOString(), "2000-02-29T00:00:00.000Z");
  assert.equal(saveCount, 2);
});

test("admin profile accepts empty optional values and rejects invalid birth dates", async (t) => {
  let saveCount = 0;
  const admin = {
    universidad: "Escuela anterior",
    fechaNacimiento: new Date("2000-01-01T00:00:00.000Z"),
    async save() {
      saveCount += 1;
    },
    toObject() {
      return {};
    },
  };
  mockAdmin(t, admin);

  const clearResponse = responseStub();
  await actualizarPerfilAdmin({
    params: { id: adminId },
    body: { universidad: "", fechaNacimiento: null },
  }, clearResponse);
  assert.equal(clearResponse.statusCode, 200);
  assert.equal(admin.universidad, "");
  assert.equal(admin.fechaNacimiento, null);

  const invalidResponse = responseStub();
  await actualizarPerfilAdmin({
    params: { id: adminId },
    body: { fechaNacimiento: "2023-02-29" },
  }, invalidResponse);
  assert.equal(invalidResponse.statusCode, 400);
  assert.equal(saveCount, 1);
});

test("admin profile includes optional fields for legacy accounts", () => {
  const response = responseStub();
  perfilAdmin({
    user: {
      toJSON: () => ({
        _id: adminId,
        nombre: "Ada",
        token: "hidden",
      }),
    },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.universidad, "");
  assert.equal(response.body.fechaNacimiento, null);
  assert.equal("token" in response.body, false);
});

test("admin profile returns birth date as YYYY-MM-DD", () => {
  const response = responseStub();
  perfilAdmin({
    user: {
      toJSON: () => ({
        fechaNacimiento: new Date("2000-02-29T00:00:00.000Z"),
        universidad: "Escuela Politécnica Nacional",
      }),
    },
  }, response);

  assert.equal(response.body.fechaNacimiento, "2000-02-29");
  assert.equal(response.body.universidad, "Escuela Politécnica Nacional");
});
