import {
  DomainModelDocumentSyntaxSchema,
  equalJsonData,
  isDomainModelDocumentShape,
  type DomainModelDocument,
} from '@evidence/schema';
import {
  dedupeIssues,
  DomainModelValidationError,
  type ValidationResult,
} from './errors.js';
import { mapZodIssues } from './mapZodIssues.js';
import { refineDomainModel } from './validateDocument.js';

export const DomainModelDocumentSchema =
  DomainModelDocumentSyntaxSchema.superRefine(refineDomainModel);

export function strictValidateDomainModel(input: unknown): ValidationResult {
  const syntax = DomainModelDocumentSyntaxSchema.safeParse(input);
  if (!syntax.success) {
    const parsed = DomainModelDocumentSchema.safeParse(input);
    return {
      valid: false,
      issues: dedupeIssues(
        mapZodIssues((parsed.error ?? syntax.error).issues, input),
      ),
    };
  }
  const document =
    isDomainModelDocumentShape(input) && equalJsonData(input, syntax.data)
      ? input
      : syntax.data;
  const errors: Parameters<typeof mapZodIssues>[0][number][] = [];
  const notices: typeof errors = [];
  refineDomainModel(
    document,
    { addIssue: (issue) => errors.push(issue) },
    { addIssue: (issue) => notices.push(issue) },
  );
  const warnings = mapZodIssues(notices, input);
  return {
    valid: errors.length === 0,
    issues: dedupeIssues(mapZodIssues(errors, input)),
    ...(warnings.length && { warnings }),
  };
}

export function assertValidDomainModel(
  input: unknown,
): asserts input is DomainModelDocument {
  const result = strictValidateDomainModel(input);
  if (!result.valid) throw new DomainModelValidationError(result.issues);
}
