import http from 'node:http';
import { getConfig, loadEnvFile } from './config.js';
import { createApp } from './app.js';

loadEnvFile();
const config = getConfig();
const handler = createApp({ config });
const server = http.createServer(handler);

server.listen(config.port, () => {
  console.log(`[EventSync API] Listening on ${config.publicApiBaseUrl}`);
  console.log(`[EventSync API] Database: ${config.databaseMode} | Storage: ${config.storageMode}`);
});
