export interface ApiNetworkProjection {
  readonly edges: readonly {
    readonly sourceEntityRef?: string;
    readonly targetId: string;
    readonly rel: string;
    readonly layer: string;
    readonly brokenByOverlay: boolean;
  }[];
}

export type LiveChainStatus =
  | 'locked'
  | 'ready'
  | 'passed'
  | 'async'
  | 'failed'
  | 'unknown'
  | 'guard';

interface LiveChainReceipt {
  readonly status?: number;
  readonly passed: boolean;
  readonly resultUnknown?: boolean;
}

export interface LiveChainStepState {
  readonly ref: string;
  readonly entityId: string;
  readonly routeId: string;
  readonly url?: string;
  readonly navigation:
    | { kind: 'entry' }
    | { kind: 'follow-location'; fromStepRef: string }
    | { kind: 'follow-hal'; fromStepRef: string; rel: string };
  readonly receipt?: LiveChainReceipt;
  readonly caseIds: readonly string[];
}

export interface LiveChainState {
  readonly steps: readonly LiveChainStepState[];
  readonly caseReceipts: Readonly<Record<string, LiveChainReceipt>>;
}

export interface LiveChainEdge {
  readonly source: string;
  readonly target: string;
  readonly stepRef: string;
  readonly label: string;
  readonly breach: boolean;
  readonly available: boolean;
}

export interface LiveChainOverlaySnapshot {
  readonly nodes: ReadonlyMap<
    string,
    readonly { ref: string; status: LiveChainStatus }[]
  >;
  readonly edges: readonly LiveChainEdge[];
}
