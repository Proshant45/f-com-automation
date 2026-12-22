const failureCodes = new Map([
  ["ECONNREFUSED", "database_connection"],
  ["ECONNRESET", "database_connection"],
  ["ENOTFOUND", "database_connection"],
  ["ETIMEDOUT", "database_timeout"],
  ["08001", "database_connection"],
  ["08006", "database_connection"],
  ["28P01", "database_credentials"],
  ["3D000", "database_missing"],
  ["42P01", "database_schema"],
  ["42703", "database_schema"],
  ["42501", "database_permissions"],
  ["53300", "database_capacity"],
  ["57014", "database_timeout"],
  ["57P01", "database_connection"],
  ["40P01", "database_retryable"],
  ["40001", "database_retryable"],
  ["23505", "database_conflict"],
  ["23503", "database_constraint"],
]);

/** Only allowlisted codes escape the cause chain; messages, SQL and values never do. */
export function errorDiagnostics(error: unknown): {
  failureCategory: string;
  failureCode?: string;
} {
  let current = error;
  // Drizzle and Better Auth wrap database errors. Bound traversal for cyclic causes.
  for (let depth = 0; depth < 8 && current instanceof Error; depth++) {
    if ("code" in current && typeof current.code === "string") {
      const category = failureCodes.get(current.code);
      if (category) return { failureCategory: category, failureCode: current.code };
    }
    current = current.cause;
  }
  return { failureCategory: "unexpected_error" };
}
