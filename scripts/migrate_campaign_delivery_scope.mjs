import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

mongoose.set("autoIndex", false);

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(scriptDirectory, "..", ".env") });
const uri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/donaty";
const collection = "entregas_campana";

try {
  await mongoose.connect(uri);
  const deliveries = mongoose.connection.collection(collection);
  const existingIndexes = await deliveries.listIndexes().toArray();
  const legacyCampaignIndexes = existingIndexes.filter((index) =>
    index.unique === true
    && Object.keys(index.key || {}).length === 1
    && index.key.campana === 1
  );
  const migrated = await deliveries.updateMany(
    { tipoEntrega: { $exists: false } },
    { $set: { tipoEntrega: "general" } }
  );

  for (const index of legacyCampaignIndexes) {
    await deliveries.dropIndex(index.name);
  }
  await deliveries.createIndex(
    { campana: 1 },
    {
      name: "campana_1",
      unique: true,
      partialFilterExpression: { tipoEntrega: "general" },
    }
  );
  await deliveries.createIndex(
    { campana: 1, puntoRecoleccionRef: 1 },
    {
      name: "campana_1_puntoRecoleccionRef_1",
      unique: true,
      partialFilterExpression: { tipoEntrega: "punto" },
    }
  );

  console.log(
    `Migración de entregas terminada. Registros generales marcados: ${migrated.modifiedCount}; índices únicos generales eliminados: ${legacyCampaignIndexes.length}.`
  );
} catch (error) {
  console.error("No se pudo migrar el alcance de las entregas de campaña:", error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
