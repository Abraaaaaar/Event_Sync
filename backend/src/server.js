import http from 'node:http';
import { getConfig, loadEnvFile } from './config.js';
import { createApp } from './app.js';

loadEnvFile();
const config = getConfig();
if (config.databaseMode === 'local' || config.storageMode === 'local') {
  console.warn('Local data requires a persistent volume on hosted services. Check both database and storage paths before using real media.');
}
const handler = createApp({ config });
const server = http.createServer(handler);

server.listen(config.port, () => {
  console.log(`[EventSync API] Listening on ${config.publicApiBaseUrl}`);
  console.log(`[EventSync API] Database: ${config.databaseMode} | Storage: ${config.storageMode}`);
});
