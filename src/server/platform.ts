export const ADMIN_EMAIL = "admin@grafito.app";
export const ADMIN_INITIAL_PASSWORD = "admin";
/** Minimum password length that avoids forced change on sign-in. */
export const STRONG_PASSWORD = 8;

export function emailForUsername(username: string): string | null {
  const name = username.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9._-]{0,31})$/.test(name)) return null;
  return `${name}@grafito.app`;
}

export type EngineName = "postgres" | "pglite" | "elasticsearch" | "minio";

export function elasticUrl(): string | null {
  const value = process.env.ELASTICSEARCH_URL?.trim();
  return value || null;
}

export function objectStorageEnv(): {
  endpoint: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  region: string;
} | null {
  const endpoint = process.env.S3_ENDPOINT?.trim();
  const bucket = process.env.S3_BUCKET?.trim();
  const accessKey = process.env.S3_ACCESS_KEY?.trim();
  const secretKey = process.env.S3_SECRET_KEY?.trim();
  if (!endpoint || !bucket || !accessKey || !secretKey) return null;
  return {
    endpoint: endpoint.replace(/\/$/, ""),
    bucket,
    accessKey,
    secretKey,
    region: process.env.S3_REGION?.trim() || "us-east-1",
  };
}

export function relationalEngine(): "postgres" | "pglite" {
  return process.env.DATABASE_URL?.trim() ? "postgres" : "pglite";
}

/** Where search finds its candidates: Grafeno with GRAFITO_SEARCH=grafeno (prototype). */
export function documentEngine(): "grafeno" | "elasticsearch" | "postgres" {
  if (
    process.env.GRAFITO_SEARCH?.trim().toLowerCase() === "grafeno" &&
    process.env.GRAFENO_URL?.trim()
  )
    return "grafeno";
  return elasticUrl() ? "elasticsearch" : "postgres";
}

/** File byte storage backend; see server/blobs.ts. */
export function fileEngine(): "minio" | "postgres" {
  return objectStorageEnv() ? "minio" : "postgres";
}
