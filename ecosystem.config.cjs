const fs = require("node:fs");
const path = require("node:path");

/**
 * Duksan Global Portal PM2 설정 (192.168.200.65 통합 서버)
 *
 * - 같은 서버에서 DUKSAN Portal 이 3000/3001(외부), 3100/3101/3200/3201(내부)을 사용합니다.
 *   글로벌 포털은 이 포트를 쓰면 안 됩니다.
 * - 포트는 .env 의 PORT 한 곳에서만 정합니다(기본 4173). PM2 env 값이 .env 보다 우선하므로
 *   여기에 포트를 직접 적으면 .env 설정이 무시됩니다.
 * - PORT 변경 후에는 아래 명령으로 이 파일을 다시 읽혀야 합니다.
 *     pm2.cmd startOrRestart ecosystem.config.cjs --update-env
 */

const RESERVED_PORTS = [3000, 3001, 3100, 3101, 3200, 3201];
const DEFAULT_PORT = "4173";

function readEnvFile() {
  const file = path.join(__dirname, ".env");
  if (!fs.existsSync(file)) return {};
  return require("dotenv").parse(fs.readFileSync(file));
}

const env = readEnvFile();
const port = (env.PORT || DEFAULT_PORT).trim();
if (RESERVED_PORTS.includes(Number(port))) {
  throw new Error(
    `글로벌 포털 PORT=${port} 는 DUKSAN Portal 전용 포트입니다. .env 의 PORT 를 4173 또는 80 으로 바꾸세요.`
  );
}

const logsDir = path.join(__dirname, "logs");
try {
  fs.mkdirSync(logsDir, { recursive: true });
} catch {}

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
        HOST: (env.HOST || "0.0.0.0").trim(),
        PORT: port,
      },
      output: path.join(logsDir, "global-portal-out.log"),
      error: path.join(logsDir, "global-portal-error.log"),
      log_date_format: "YYYY-MM-DD HH:mm:ss",
    },
  ],
};
