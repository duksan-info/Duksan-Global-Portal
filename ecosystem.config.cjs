const fs = require("node:fs");
const path = require("node:path");

const logsDir = path.join(__dirname, "logs");
try {
  fs.mkdirSync(logsDir, { recursive: true });
} catch { }

module.exports = {
  apps: [
    {
      name: "duksan-global-portal",
      script: path.join(__dirname, "scripts", "serve.mjs"),
      cwd: __dirname,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "256M",
      env: {
        NODE_ENV: "production",
        HOST: "0.0.0.0",
        PORT: "4000",
      },
      output: path.join(logsDir, "global-portal-out.log"),
      error: path.join(logsDir, "global-portal-error.log"),
      log_date_format: "YYYY-MM-DD HH:mm:ss",
    },
  ],
};
