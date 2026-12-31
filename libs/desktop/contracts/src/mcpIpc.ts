export const EVIDENCE_MCP_IPC_CHANNELS = {
  request: 'evidence:mcp:request',
  response: 'evidence:mcp:response',
  captureMode: 'evidence:mcp:capture-mode',
  status: 'evidence:mcp:status',
} as const;

export type McpRendererMethod = 'get_capture_rect';

export interface McpRendererRequest {
  requestId: string;
  method: McpRendererMethod;
  payload: unknown;
}

export type McpRendererResponse =
  | { requestId: string; success: true; result: unknown }
  | {
      requestId: string;
      success: false;
      error: { code: string; message: string };
    };

export interface McpStatus {
  listening: boolean;
  endpoint: string | null;
  connections: number;
  calls: number;
  registeredClients: readonly string[];
  error: string | null;
}

export interface EvidenceMcpApi {
  getStatus: () => Promise<McpStatus>;
  onStatus: (listener: (status: McpStatus) => void) => () => void;
  onRequest: (listener: (request: McpRendererRequest) => void) => () => void;
  respond: (response: McpRendererResponse) => void;
  onCaptureMode: (listener: (active: boolean) => void) => () => void;
}
