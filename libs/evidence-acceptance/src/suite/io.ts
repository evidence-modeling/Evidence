import { readAcceptanceManifestText } from '@evidence/model-io';
import type { AcceptancePlan } from '@evidence/acceptance-compiler';
import { parseSuite, suiteManifest } from './schema.js';

export async function readAcceptanceSuite(
  directory: string,
): Promise<AcceptancePlan> {
  try {
    return parseSuite(readAcceptanceManifestText(directory, suiteManifest));
  } catch (error) {
    throw new Error(
      `Invalid generated acceptance plan: ${directory}. Run evidence export --tests. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
