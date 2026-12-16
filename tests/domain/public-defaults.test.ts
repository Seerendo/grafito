import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPOSE_DEFAULTS,
  isLocalInstallation,
  publicDefaultsInUse,
} from "../../src/domain/public-defaults.ts";

const composeEnv = {
  DATABASE_URL: `postgres://grafito:${COMPOSE_DEFAULTS.postgresPassword}@postgres:5432/grafito`,
  S3_ENDPOINT: "http://minio:9000",
  S3_SECRET_KEY: COMPOSE_DEFAULTS.s3SecretKey,
  REDIS_URL: `redis://:${COMPOSE_DEFAULTS.redisPassword}@redis:6379`,
  GRAFENO_URL: "http://grafeno:7810",
  GRAFENO_TOKEN: COMPOSE_DEFAULTS.grafenoToken,
};

test("en este equipo no avisa", () => {
  assert.equal(isLocalInstallation(undefined), true);
  assert.equal(isLocalInstallation("http://127.0.0.1:8080"), true);
  assert.equal(isLocalInstallation("http://localhost:8080"), true);
  assert.deepEqual(
    publicDefaultsInUse({ ...composeEnv, BETTER_AUTH_URL: "http://127.0.0.1:8080" }),
    [],
  );
});

test("en un servidor nombra cada valor público que sigue igual", () => {
  assert.deepEqual(
    publicDefaultsInUse({ ...composeEnv, BETTER_AUTH_URL: "https://notas.ejemplo.com" }),
    ["POSTGRES_PASSWORD", "S3_SECRET_KEY", "REDIS_PASSWORD", "GRAFENO_TOKEN"],
  );
  assert.deepEqual(
    publicDefaultsInUse({ ...composeEnv, BETTER_AUTH_URL: "http://192.168.1.20:8080" }),
    ["POSTGRES_PASSWORD", "S3_SECRET_KEY", "REDIS_PASSWORD", "GRAFENO_TOKEN"],
  );
});

test("los valores cambiados y los servicios apagados no cuentan", () => {
  assert.deepEqual(
    publicDefaultsInUse({
      BETTER_AUTH_URL: "https://notas.ejemplo.com",
      DATABASE_URL: "postgres://grafito:otra%40clave@postgres:5432/grafito",
      S3_ENDPOINT: "http://minio:9000",
      S3_SECRET_KEY: "una-clave-propia",
      GRAFENO_URL: "",
      GRAFENO_TOKEN: COMPOSE_DEFAULTS.grafenoToken,
    }),
    [],
  );
});

test("sin Postgres (PGLite) no hay contraseña que revisar", () => {
  assert.deepEqual(publicDefaultsInUse({ BETTER_AUTH_URL: "https://notas.ejemplo.com" }), []);
});
