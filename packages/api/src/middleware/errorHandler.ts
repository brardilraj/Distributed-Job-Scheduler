import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod/v4";
import type { ApiError } from "@job-scheduler/shared";
import { HttpError } from "../errors";

export function errorHandler(error: FastifyError | Error, request: FastifyRequest, reply: FastifyReply) {
  const send = (status: number, body: ApiError) => reply.code(status).send(body);

  if (error instanceof ZodError) {
    return send(400, {
      error: "validation_error",
      message: error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
      details: error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
    });
  }
  if (error instanceof HttpError) return send(error.statusCode, { error: error.error, message: error.message });

  if ("code" in error && error.code === "23505") {
    return send(409, { error: "conflict", message: "It already exists" });
  }
  // Errors raised by Fastify itself: bad JSON, rate limits and so on.
  if ("statusCode" in error && error.statusCode && error.statusCode < 500) {
    return send(error.statusCode, { error: error.code ?? "bad_request", message: error.message });
  }

  request.log.error({ err: error }, "Unhandled error");
  return send(500, { error: "internal_error", message: "Something went wrong on the server" });
}
