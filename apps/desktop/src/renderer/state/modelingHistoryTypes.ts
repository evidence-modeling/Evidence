export interface ModelingHistoryMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface ModelingHistorySession {
  id: string;
  updatedAt: string;
  truncated?: boolean;
  messages: ModelingHistoryMessage[];
}
