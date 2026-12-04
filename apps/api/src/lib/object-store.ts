import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { AppConfig } from "../config.js";
import { attachmentContentDisposition } from "./content-disposition.js";

export type ObjectHead = {
  contentLength: number;
  contentType: string | undefined;
};

export type ObjectStore = {
  presignPut(input: {
    key: string;
    contentType: string;
    byteSize: number;
    expiresInSeconds: number;
  }): Promise<string>;
  /** `downloadFilename` signs a `Content-Disposition: attachment` override into the URL. */
  presignGet(input: { key: string; expiresInSeconds: number; downloadFilename?: string }): Promise<string>;
  head(key: string): Promise<ObjectHead | null>;
  get(key: string): Promise<Buffer | null>;
  getRange(key: string, start: number, end: number): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
};

export function createS3ObjectStore(
  config: Pick<
    AppConfig,
    "r2Endpoint" | "r2AccessKeyId" | "r2SecretAccessKey" | "r2Bucket" | "r2Region" | "r2ForcePathStyle"
  >,
): ObjectStore {
  const client = new S3Client({
    region: config.r2Region,
    endpoint: config.r2Endpoint,
    forcePathStyle: config.r2ForcePathStyle,
    credentials: {
      accessKeyId: config.r2AccessKeyId,
      secretAccessKey: config.r2SecretAccessKey,
    },
  });
  const bucket = config.r2Bucket;

  return {
    async presignPut(input) {
      return getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: bucket,
          Key: input.key,
          ContentType: input.contentType,
          ContentLength: input.byteSize,
        }),
        { expiresIn: input.expiresInSeconds },
      );
    },

    async presignGet(input) {
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: bucket,
          Key: input.key,
          ...(input.downloadFilename
            ? { ResponseContentDisposition: attachmentContentDisposition(input.downloadFilename) }
            : {}),
        }),
        { expiresIn: input.expiresInSeconds },
      );
    },

    async head(key) {
      try {
        const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return {
          contentLength: result.ContentLength ?? 0,
          contentType: result.ContentType,
        };
      } catch (error) {
        if (isNotFound(error)) {
          return null;
        }
        throw error;
      }
    },

    async get(key) {
      try {
        const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (!result.Body) {
          return null;
        }
        return Buffer.from(await result.Body.transformToByteArray());
      } catch (error) {
        if (isNotFound(error)) {
          return null;
        }
        throw error;
      }
    },

    async getRange(key, start, end) {
      try {
        const result = await client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: key,
            Range: `bytes=${start}-${end}`,
          }),
        );
        if (!result.Body) {
          return null;
        }
        return Buffer.from(await result.Body.transformToByteArray());
      } catch (error) {
        if (isNotFound(error)) {
          return null;
        }
        throw error;
      }
    },

    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}

function isNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const name = "name" in error ? String(error.name) : "";
  const status =
    "$metadata" in error &&
    error.$metadata &&
    typeof error.$metadata === "object" &&
    "httpStatusCode" in error.$metadata
      ? Number(error.$metadata.httpStatusCode)
      : 0;
  return name === "NotFound" || name === "NoSuchKey" || status === 404;
}
