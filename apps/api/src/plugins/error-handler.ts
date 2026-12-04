import type { FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { AppError, ErrorCode } from "../errors.js";

type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * Framework-level client errors (malformed JSON, body too large, unsupported
 * media type, unknown route) are the caller's fault. They must keep their 4xx
 * status and the standard envelope instead of surfacing as INTERNAL_ERROR.
 */
function clientErrorBody(statusCode: number): { code: ErrorCodeValue; message: string } {
  switch (statusCode) {
    case 404:
      return { code: ErrorCode.ROUTE_NOT_FOUND, message: "Route not found" };
    case 413:
      return { code: ErrorCode.PAYLOAD_TOO_LARGE, message: "Request body is too large" };
    case 415:
      return { code: ErrorCode.UNSUPPORTED_MEDIA_TYPE, message: "Unsupported media type" };
    case 429:
      return { code: ErrorCode.RATE_LIMITED, message: "Too many requests" };
    default:
      return { code: ErrorCode.VALIDATION_ERROR, message: "Request could not be processed" };
  }
}

export async function registerErrorHandler(app: FastifyInstance): Promise<void> {
  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send({
      success: false,
      data: null,
      error: clientErrorBody(404),
    });
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        success: false,
        data: null,
        error: { code: error.code, message: error.message },
      });
    }

    if (error instanceof ZodError) {
      return reply.status(400).send({
        success: false,
        data: null,
        error: { code: ErrorCode.VALIDATION_ERROR, message: "Request validation failed" },
      });
    }

    const statusCode =
      error instanceof Error && "statusCode" in error && typeof error.statusCode === "number"
        ? error.statusCode
        : 500;
    if (statusCode >= 400 && statusCode < 500) {
      return reply.status(statusCode).send({
        success: false,
        data: null,
        error: clientErrorBody(statusCode),
      });
    }

    app.log.error({ err: error }, "unhandled_error");

    const isProduction = process.env.NODE_ENV === "production";
    return reply.status(500).send({
      success: false,
      data: null,
      error: {
        code: ErrorCode.INTERNAL_ERROR,
        message: isProduction
          ? "An unexpected error occurred"
          : error instanceof Error
            ? error.message
            : "An unexpected error occurred",
      },
    });
  });
}
