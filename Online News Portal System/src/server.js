const { createApp } = require('./app');

const BASE_PORT = Number(process.env.PORT || 3000);
const MAX_PORT_ATTEMPTS = 20;
const { server } = createApp();

let currentPort = BASE_PORT;
let attempts = 0;

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && !process.env.PORT && attempts < MAX_PORT_ATTEMPTS) {
    attempts += 1;
    const nextPort = BASE_PORT + attempts;
    console.warn(`Port ${currentPort} is already in use. Trying port ${nextPort}...`);
    currentPort = nextPort;
    server.listen(currentPort);
    return;
  }
  console.error(`Failed to start server on port ${currentPort}:`, err.message);
  process.exit(1);
});

server.on('listening', () => {
  console.log(`Online News Portal System running at http://localhost:${currentPort}`);
});

server.listen(currentPort);
