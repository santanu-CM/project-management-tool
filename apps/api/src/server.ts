import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { prisma } from "./lib/prisma.js";

const config = loadConfig();
const app = await buildApp(config);

const shutdown = async () => {
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: config.apiPort, host: "0.0.0.0" });
