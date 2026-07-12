import { FastifyError, FastifyRequest, FastifyReply } from "fastify";
import { ZodError } from "zod";

export function errorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply
) {
  // Zod validation errors
  if (error instanceof ZodError) {
    return reply.code(400).send({
      error: "Validation Error",
      message: "Invalid request data",
      details: error.errors.map((e) => ({
        field: e.path.join("."),
        message: e.message,
      })),
    });
  }

  // Fastify errors (400 range)
  const statusCode = (error as FastifyError).statusCode ?? 500;
  if (statusCode >= 400 && statusCode < 500) {
    return reply.code(statusCode).send({
      error: (error as FastifyError).code ?? "Bad Request",
      message: error.message,
    });
  }

  // Duplicate key violations
  if ((error as any).code === "23505") {
    return reply.code(409).send({
      error: "Conflict",
      message: "Resource already exists",
    });
  }

  // Unknown internal errors
  request.log.error({ err: error }, "Unhandled error");
  reply.code(500).send({
    error: "Internal Server Error",
    message: process.env.NODE_ENV === "production" ? "An unexpected error occurred" : error.message,
  });
}
