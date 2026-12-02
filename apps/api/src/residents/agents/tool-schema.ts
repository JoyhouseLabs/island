import Ajv2020 from "ajv/dist/2020.js";
import Ajv from "ajv";
import { ApiError } from "../../core/errors.js";

export function toolValidator(schema: Record<string, unknown>) {
  if (JSON.stringify(schema).length > 12000 || schema.type !== "object")
    throw new Error("Invalid tool schema");
  const dialect = String(
    schema.$schema ?? "https://json-schema.org/draft/2020-12/schema",
  );
  const options = { strict: false, allErrors: false, validateFormats: false };
  const validator = dialect.includes("draft-07")
    ? new Ajv.default(options)
    : new Ajv2020.default(options);
  // No asynchronous schema loading: external $ref is rejected, never fetched.
  return validator.compile(schema);
}
export function validateToolInput(
  schema: Record<string, unknown>,
  value: Record<string, unknown>,
) {
  if (
    Buffer.byteLength(JSON.stringify(value)) > 4000 ||
    !toolValidator(schema)(value)
  )
    throw new ApiError(400, "MCP_ARGUMENTS", "技能参数不符合工具要求。");
}
