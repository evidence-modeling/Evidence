import type { ModelDelivery } from './projection/modelDelivery.js';
import type { Diagnostic } from './diagnostics.js';

export interface EvidenceApiSnapshot extends ModelDelivery {
  apiId: string;
  diagnostics: readonly Diagnostic[];
  digests: {
    model: string;
    checkReport?: string;
  };
}
