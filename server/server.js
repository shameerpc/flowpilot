import mongoose from 'mongoose';
import app from './src/app.js';
import { connectDB } from './src/config/db.js';
import { env } from './src/config/env.js';
import { startCronJobs, stopCronJobs } from './src/services/cronService.js';

const startServer = async () => {
  await connectDB();

  const server = app.listen(env.port, () => {
    console.log(`FlowPilot API listening on port ${env.port} (${env.nodeEnv})`);
    const safeAiBaseUrl = (() => {
      try {
        const parsed = new URL(env.aiBaseUrl);
        return `${parsed.origin}${parsed.pathname}`;
      } catch {
        return String(env.aiBaseUrl).split(/[?#]/)[0];
      }
    })();
    // Non-secret config summary only (never log the API key itself).
    console.log(
      `[config] AI: provider=${env.aiProvider}, model=${env.aiModel}, baseUrl=${safeAiBaseUrl}, keySource=${env.aiApiKeySource}, keyConfigured=${Boolean(env.aiApiKey)}, cronEnabled=${env.enableCronJobs}`
    );
  });

  startCronJobs();

  let isShuttingDown = false;

  const shutdown = (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;

    console.log(`${signal} received. Shutting down gracefully...`);

    // Bound shutdown time so Render's replacement instance is never held up.
    const forceExitTimer = setTimeout(() => {
      console.error('Graceful shutdown timed out; forcing exit.');
      process.exit(1);
    }, 10_000);

    server.close(async () => {
      try {
        await stopCronJobs();
        await mongoose.connection.close();
        clearTimeout(forceExitTimer);
        process.exit(0);
      } catch (error) {
        clearTimeout(forceExitTimer);
        console.error(`Error during shutdown: ${error.message}`);
        process.exit(1);
      }
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
};

startServer().catch((error) => {
  console.error(`Failed to start server: ${error.message}`);
  process.exit(1);
});
