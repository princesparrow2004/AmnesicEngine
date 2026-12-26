import { createAmnesicServer } from './server.js';

const service = createAmnesicServer();
const address = await service.listen();
const host = typeof address === 'object' ? address.address : service.host;
const port = typeof address === 'object' ? address.port : service.port;
process.stdout.write('AmnesicEngine listening on http://' + host + ':' + port + '\n');
process.stdout.write('Database: ' + (service.db ? 'ready' : 'unavailable') + '\n');

let closing = false;
async function shutdown(signal) {
    if (closing) return;
    closing = true;
    process.stdout.write('\n' + signal + ': shutting down AmnesicEngine\n');
    try { await service.close(); process.exitCode = 0; }
    catch (error) { process.stderr.write('Shutdown failed: ' + error.message + '\n'); process.exitCode = 1; }
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
