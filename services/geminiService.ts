
import { GoogleGenAI } from "@google/genai";
import { PDFDocument } from 'pdf-lib';
import { VoterRecord, AiProvider } from '../types';
import * as pdfjsProxy from 'pdfjs-dist';

// Handle esm.sh default export behavior for PDF.js
// The library might be on the .default property depending on the environment
const pdfjsLib = (pdfjsProxy as any).default || pdfjsProxy;

// Initialize PDF.js worker
if (pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://esm.sh/pdfjs-dist@3.11.174/build/pdf.worker.min.mjs';
}

const CHUNK_PAGES = 1; // Process 1 page at a time

// Helper: Base64 to Uint8Array
function base64ToUint8Array(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

// Helper: Sleep
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Helper: Convert PDF Base64 to Image Base64 (JPEG) using Canvas
// This is needed for OpenAI which doesn't support PDF upload in Chat Completions Vision
async function pdfBase64ToImageBase64(pdfBase64: string): Promise<string> {
    try {
        const pdfData = base64ToUint8Array(pdfBase64);
        const loadingTask = pdfjsLib.getDocument({ data: pdfData });
        const pdf = await loadingTask.promise;
        const page = await pdf.getPage(1); // We assume chunk is 1 page
        
        // Scale 2.0 for better OCR resolution
        const viewport = page.getViewport({ scale: 2.0 });
        
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        
        if (!ctx) throw new Error('Could not get canvas context');
        
        await page.render({ canvasContext: ctx, viewport }).promise;
        
        // Return JPEG base64 (without prefix for consistency in some APIs, but generic use usually needs it)
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        return dataUrl.split(',')[1];
    } catch (e) {
        console.error("PDF to Image conversion failed:", e);
        throw new Error("Failed to render PDF page for OCR");
    }
}

// --- GEMINI IMPLEMENTATION ---

async function generateWithGemini(apiKey: string, prompt: string, pdfBase64: string, maxRetries = 5): Promise<string> {
    const ai = new GoogleGenAI({ apiKey });
    let attempt = 0;
    while (attempt < maxRetries) {
        try {
             const response = await ai.models.generateContent({
                model: 'gemini-2.5-flash',
                contents: {
                    parts: [
                        { inlineData: { mimeType: 'application/pdf', data: pdfBase64 } },
                        { text: prompt }
                    ]
                }
            });
            return response.text || '';
        } catch (error: any) {
            attempt++;
            const isRateLimit = error.status === 429 || error.code === 429 || (error.message && error.message.includes('429')) || (error.message && error.message.includes('quota'));
            if (isRateLimit && attempt < maxRetries) {
                const delay = Math.pow(2, attempt) * 2000 + Math.random() * 1000;
                console.warn(`Gemini 429. Retry ${attempt}/${maxRetries} in ${Math.round(delay/1000)}s...`);
                await sleep(delay);
                continue;
            }
            throw error;
        }
    }
    throw new Error('Max retries exceeded for Gemini API');
}

// --- OPENAI IMPLEMENTATION ---

async function generateWithOpenAI(apiKey: string, prompt: string, pdfBase64: string): Promise<string> {
    // 1. Convert PDF Page to Image
    const imageBase64 = await pdfBase64ToImageBase64(pdfBase64);
    
    // 2. Call OpenAI API
    try {
        const response = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: "gpt-4o", // Strong model for OCR
                messages: [
                    {
                        role: "user",
                        content: [
                            { type: "text", text: prompt + " Return valid JSON." },
                            { 
                                type: "image_url", 
                                image_url: { 
                                    url: `data:image/jpeg;base64,${imageBase64}`,
                                    detail: "high"
                                } 
                            }
                        ]
                    }
                ],
                response_format: { type: "json_object" },
                max_tokens: 4096
            })
        });

        if (!response.ok) {
            const err = await response.json();
            throw new Error(`OpenAI Error: ${err.error?.message || response.statusText}`);
        }

        const data = await response.json();
        return data.choices[0].message.content || '';
    } catch (e) {
        console.error("OpenAI API call failed", e);
        throw e;
    }
}

// --- MAIN EXTRACTION ---

async function extractDataFromChunk(
    apiKey: string, 
    provider: AiProvider, 
    chunkBase64: string
): Promise<VoterRecord[]> {
    
    // Strict JSON prompt
    const prompt = `You are a strict data extraction engine. 
    Extract all voter records from this electoral roll page.
    Return ONLY a raw JSON array. No markdown formatting, no backticks, no introduction.
    
    Each object in the array must have these exact keys:
    - orderNumber: string (The sequence number usually on the left)
    - fullName: string (Last Name, First Name)
    - address: string (Full address including number)
    - idType: string (DNI, LE, LC, etc)
    - idNumber: string (The identity document number)
    - birthYear: string (Year of birth or "Clase")
    - voted: boolean (false by default)

    If the page contains no voter records, return [].
    Clean up any OCR noise. Ensure idNumber only contains digits.`;

    try {
        let text = '';
        if (provider === 'OPENAI') {
            text = await generateWithOpenAI(apiKey, prompt, chunkBase64);
        } else {
            text = await generateWithGemini(apiKey, prompt, chunkBase64);
        }
        
        const cleanText = text.replace(/```json/g, '').replace(/```/g, '').trim();
        if (!cleanText.startsWith('[') && !cleanText.endsWith(']')) {
            const match = cleanText.match(/\[.*\]/s);
            if (match) return JSON.parse(match[0]);
             // Try parsing as object if it returned a wrapper like { "records": [...] }
            if (cleanText.startsWith('{')) {
                const obj = JSON.parse(cleanText);
                return Array.isArray(obj.records) ? obj.records : (Array.isArray(obj.data) ? obj.data : []);
            }
            return [];
        }
        return JSON.parse(cleanText);
    } catch (e) {
        console.error("Chunk extraction error", e);
        return [];
    }
}

export const extractDataFromPdf = async (
  apiKey: string,
  base64Pdf: string,
  provider: AiProvider = 'GEMINI',
  onProgress?: (current: number, total: number) => void
): Promise<VoterRecord[]> => {
  try {
    const pdfBytes = base64ToUint8Array(base64Pdf);
    const pdfDoc = await PDFDocument.load(pdfBytes);
    const totalPages = pdfDoc.getPageCount();
    
    const chunkPages = CHUNK_PAGES; 
    const allRecords: VoterRecord[] = [];

    for (let i = 0; i < totalPages; i += chunkPages) {
      const start = i;
      const end = Math.min(i + chunkPages - 1, totalPages - 1);

      if (onProgress) onProgress(end + 1, totalPages);

      const newPdf = await PDFDocument.create();
      const pageIndices = Array.from({ length: end - start + 1 }, (_, k) => start + k);
      const copied = await newPdf.copyPages(pdfDoc, pageIndices);
      copied.forEach(p => newPdf.addPage(p));
      const chunkBase64 = await newPdf.saveAsBase64({ dataUri: false });

      try {
        const records = await extractDataFromChunk(apiKey, provider, chunkBase64);
        if (Array.isArray(records) && records.length > 0) allRecords.push(...records);
      } catch (chunkErr) {
        console.error(`Chunk ${start+1}-${end+1} failed:`, chunkErr);
      }

      // Delay to be polite to APIs (Gemini needs more, OpenAI less but good practice)
      if (i + chunkPages < totalPages) {
        await sleep(provider === 'GEMINI' ? 4000 : 1000);
      }
    }

    if (allRecords.length === 0) throw new Error('No records extracted from PDF');
    return allRecords;
  } catch (err: any) {
    console.error('PDF Processing Error', err);
    throw err;
  }
};
