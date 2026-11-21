const path = require('node:path');
const express = require('express');
const api = require('./routes');

function start() {
  const envPath = path.join(__dirname, '..', '.env');
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const app = express();
  app.use('/api', api);
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`HousingLens API listening on port ${port}`));
}

start();
