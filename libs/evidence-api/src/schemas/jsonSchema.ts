import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

export interface CompiledSchema {
  validate: ValidateFunction;
  errors(): readonly ErrorObject[];
}

export const compileSchema = (schema: unknown): CompiledSchema => {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: false,
    validateSchema: false,
    logger: false,
  });
  addFormats.default(ajv);
  const validate = ajv.compile(schema as object);
  return { validate, errors: () => validate.errors ?? [] };
};
