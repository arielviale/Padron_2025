
export interface VoterRecord {
  orderNumber: string;
  fullName: string;
  address: string;
  idType: string;
  idNumber: string;
  birthYear: string;
  voted: boolean;
  inferredGender?: string;
}

export interface ExtractionStats {
  totalRecords: number;
  genderSplit: { male: number; female: number };
  byGeneration: { name: string; total: number }[];
  byIdType: { name: string; value: number }[];
  genderByStreet: { name: string; male: number; female: number; total: number }[];
}

export enum AppState {
  IDLE = 'IDLE',
  PROCESSING = 'PROCESSING',
  SUCCESS = 'SUCCESS',
  ERROR = 'ERROR'
}

export interface ProcessingError {
  message: string;
  details?: string;
}

export type AiProvider = 'GEMINI' | 'OPENAI' | 'PERPLEXITY';

export interface ProcessedFile {
  name: string;
  size: number;
  processedAt: string; // ISO Date
  recordCount: number;
}