
import { GoogleGenAI, HarmCategory, HarmBlockThreshold } from "@google/genai";
import { PDFDocument } from 'pdf-lib';
import { VoterRecord, AiProvider } from '../types';
import * as pdfjsProxy from 'pdfjs-dist';

// Handle esm.sh default export behavior for PDF.js
const pdfjsLib = (pdfjsProxy as any).default || pdfjsProxy;

// Initialize PDF.js worker with a reliable CDN
if (pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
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
        
        // Return JPEG base64
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        return dataUrl.split(',')[1];
    } catch (e) {
        console.error("PDF to Image conversion failed:", e);
        throw new Error("Failed to render PDF page for OCR. Ensure your browser supports PDF.js.");
    }
}

// Helper: Extract Text from PDF Base64 (for Text-only models like Perplexity)
async function pdfBase64ToText(pdfBase64: string): Promise<string> {
    try {
        const pdfData = base64ToUint8Array(pdfBase64);
        const loadingTask = pdfjsLib.getDocument({ data: pdfData });
        const pdf = await loadingTask.promise;
        const page = await pdf.getPage(1); 
        const textContent = await page.getTextContent();
        return textContent.items.map((item: any) => item.str).join(' ');
    } catch (e) {
        console.warn("PDF Text extraction failed:", e);
        return "";
    }
}

// Helper: Advanced JSON Cleaning and Repair
function cleanAndRepairJson(text: string): string {
    if (!text) return '[]';
    
    // 1. Remove Markdown code blocks
    let cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();

    // 2. Extract Array if it's buried in text
    // Look for the first '[' and the last ']'
    const start = cleaned.indexOf('[');
    const end = cleaned.lastIndexOf(']');
    
    if (start !== -1 && end !== -1) {
        cleaned = cleaned.substring(start, end + 1);
    } else {
        // Fallback: If it looks like a single object not in array, wrap it
        if (cleaned.trim().startsWith('{') && cleaned.trim().endsWith('}')) {
            cleaned = `[${cleaned}]`;
        }
    }

    // 3. Bruteforce Repairs for common LLM JSON syntax errors
    
    // Fix: Missing comma between objects e.g. } { or }  { -> }, {
    cleaned = cleaned.replace(/}\s*\{/g, '}, {');
    
    // Fix: Trailing commas in array e.g. , ] -> ]
    cleaned = cleaned.replace(/,\s*\]/g, ']');
    
    // Fix: Trailing commas in object e.g. , } -> }
    cleaned = cleaned.replace(/,\s*\}/g, '}');

    // Fix: Quote issues (sometimes uses single quotes) - risky but helpful for strict JSON
    // cleaned = cleaned.replace(/'/g, '"'); 

    return cleaned;
}

// --- GEMINI IMPLEMENTATION ---

async function generateWithGemini(prompt: string, pdfBase64: string, maxRetries = 5): Promise<string> {
    // Guidelines: Always use process.env.API_KEY directly
    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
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
                },
                config: {
                    // Disable safety settings to ensure PII (names/IDs) in public rolls aren't blocked
                    safetySettings: [
                        { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
                        { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE },
                        { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
                        { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE }
                    ]
                }
            });
            return response.text || '';
        } catch (error: any) {
            // Rethrow Auth errors immediately
            const errMsg = error.message || JSON.stringify(error);
            if (errMsg.includes('API key') || errMsg.includes('401')) {
                throw error;
            }
            
            // Robust detection of Rate Limits (429)
            // Google often returns { error: { code: 429, message: ... } }
            const isRateLimit = 
                error.status === 429 || 
                error.code === 429 || 
                (error.error && error.error.code === 429) ||
                (typeof errMsg === 'string' && (errMsg.includes('429') || errMsg.includes('quota') || errMsg.includes('RESOURCE_EXHAUSTED')));

            attempt++;
            
            if (isRateLimit) {
                if (attempt >= maxRetries) throw error;
                
                // Exponential backoff: 4s, 8s, 16s... + jitter
                const delay = Math.pow(2, attempt + 1) * 2000 + Math.random() * 1000;
                console.warn(`Gemini 429 (Quota). Retry ${attempt}/${maxRetries} in ${Math.round(delay/1000)}s...`);
                await sleep(delay);
                continue;
            }
            // For other errors (500, 503), retry a few times too
            if (attempt < 3) {
                await sleep(2000);
                continue;
            }
            throw error;
        }
    }
    throw new Error('Max retries exceeded for Gemini API');
}

// --- OPENAI & PERPLEXITY IMPLEMENTATION (OpenAI Compatible) ---

async function generateWithOpenAICompatible(
    provider: 'OPENAI' | 'PERPLEXITY',
    apiKey: string, 
    prompt: string, 
    payloadData: string, // Can be Image Base64 (OpenAI) or Raw Text (Perplexity)
    isImage: boolean,
    maxRetries = 10
): Promise<string> {
    
    // Configuration Switch
    const config = {
        OPENAI: {
            url: 'https://api.openai.com/v1/chat/completions',
            model: 'gpt-4o'
        },
        PERPLEXITY: {
            url: 'https://api.perplexity.ai/chat/completions',
            model: 'sonar' 
        }
    }[provider];

    let attempt = 0;
    while (attempt < maxRetries) {
        try {
            const messages = [
                {
                    role: "user",
                    content: isImage 
                    ? [
                        { type: "text", text: prompt + " Return valid JSON." },
                        { 
                            type: "image_url", 
                            image_url: { 
                                url: `data:image/jpeg;base64,${payloadData}`,
                                detail: "high" 
                            } 
                        }
                      ]
                    : [
                        { type: "text", text: `${prompt}\n\nDOCUMENT CONTENT:\n${payloadData}\n\nReturn valid JSON.` }
                      ]
                }
            ];

            const bodyPayload: any = {
                model: config.model,
                messages: messages
            };
            
            // Only add JSON response format for OpenAI
            if (provider === 'OPENAI') {
                bodyPayload.response_format = { type: "json_object" };
                bodyPayload.max_tokens = 4096;
            }

            const response = await fetch(config.url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`
                },
                body: JSON.stringify(bodyPayload)
            });

            if (!response.ok) {
                const errData = await response.json().catch(() => ({}));
                const errorObj = errData.error || {};
                const errMsg = errorObj.message || JSON.stringify(errData) || response.statusText;
                const errCode = errorObj.code;
                const status = response.status;

                // 1. Auth Errors: Hard Stop
                if (status === 401 || errCode === 'invalid_api_key') {
                     throw new Error(`${provider} Auth Error: ${errMsg}`); 
                }

                // 2. Quota Errors (Billing): Hard Stop
                if (errCode === 'insufficient_quota' || (errMsg && errMsg.includes('quota'))) {
                     throw new Error(`OPENAI_QUOTA_EXCEEDED`); 
                }

                // 3. Rate Limit Errors (Speed): Retry
                if (status === 429) {
                     throw new Error(`OPENAI_RATE_LIMIT`);
                }

                // 4. Server Errors: Retry
                if (status >= 500) {
                     throw new Error(`OPENAI_SERVER_ERROR`);
                }

                throw new Error(`${provider} Error ${status}: ${errMsg}`);
            }

            const data = await response.json();
            return data.choices[0].message.content || '';

        } catch (e: any) {
            const isRetryable = e.message === 'OPENAI_RATE_LIMIT' || e.message === 'OPENAI_SERVER_ERROR';
            
            if (e.message && (
                e.message.includes('Auth Error') || 
                e.message.includes('401') ||
                e.message === 'OPENAI_QUOTA_EXCEEDED'
            )) {
                throw e;
            }

            attempt++;
            if (isRetryable && attempt < maxRetries) {
                 const delay = Math.pow(2, attempt) * 2000; 
                 console.warn(`${provider} Error (${e.message}). Retry ${attempt}/${maxRetries} in ${Math.round(delay/1000)}s...`);
                 await sleep(delay);
                 continue;
            }
            
            throw e;
        }
    }
    throw new Error(`Max retries exceeded for ${provider} API`);
}

// --- MAIN EXTRACTION ---

async function extractDataFromChunk(
    apiKey: string, 
    provider: AiProvider, 
    chunkBase64: string
): Promise<VoterRecord[]> {
    
    const prompt = `You are a specialized data extraction engine for Electoral Rolls.
    Analyze the provided document data carefully.
    It contains a list of voters.
    
    TASK:
    Extract every single voter record visible.
    
    OUTPUT FORMAT:
    Return ONLY a raw valid JSON array.
    Ensure strict JSON syntax. 
    Do NOT add comments or trailing commas.
    Quote all keys and string values.
    
    SCHEMA:
    Array<{
      "orderNumber": "string",
      "fullName": "string (Last Name, First Name)",
      "address": "string",
      "idType": "string",
      "idNumber": "string (Digits only)",
      "birthYear": "string",
      "voted": false,
      "inferredGender": "M or F (Infer from name)"
    }>

    NOTES:
    - If empty, return [].
    - Ignore headers/footers.
    - Gender MUST be 'M' or 'F'.`;

    try {
        let text = '';
        
        if (provider === 'OPENAI') {
            // OpenAI supports Vision best
            const imageBase64 = await pdfBase64ToImageBase64(chunkBase64);
            text = await generateWithOpenAICompatible('OPENAI', apiKey, prompt, imageBase64, true);
        } 
        else if (provider === 'PERPLEXITY') {
            // Perplexity primarily supports text. Convert PDF to text first.
            const extractedText = await pdfBase64ToText(chunkBase64);
            
            if (extractedText.length < 50) {
                // Not enough text, probably a scan.
                throw new Error("El archivo parece ser una imagen escaneada. Perplexity no soporta OCR visual. Por favor use Gemini o OpenAI.");
            }
            
            text = await generateWithOpenAICompatible('PERPLEXITY', apiKey, prompt, extractedText, false);
        }
        else {
            // GEMINI (Default) supports PDF natively
            text = await generateWithGemini(prompt, chunkBase64);
        }
        
        // Clean up text
        const cleanText = cleanAndRepairJson(text);
        
        if (!cleanText || cleanText === '[]') return [];

        // Try parsing
        try {
             let parsed = JSON.parse(cleanText);
             if (!Array.isArray(parsed)) {
                 if (parsed.records) parsed = parsed.records;
                 else if (parsed.data) parsed = parsed.data;
                 else if (parsed.voters) parsed = parsed.voters;
                 else parsed = [];
             }
             return parsed;
        } catch (jsonErr: any) {
            console.warn("JSON Parse Failed (Repair Attempted):", jsonErr.message, "\nText:", cleanText.substring(0, 100) + "...");
            throw jsonErr;
        }
        
    } catch (e: any) {
        const msg = e.message || '';
        const rawErr = JSON.stringify(e);
        
        const isExpectedFatal = msg.includes('OPENAI_QUOTA_EXCEEDED') || msg.includes('Auth Error') || msg.includes('401') || msg.includes('escaneada');
        
        if (!isExpectedFatal) {
            console.error("Chunk extraction error", rawErr.length > 5 ? rawErr : msg);
        }

        if (
            msg.includes('Auth') || 
            msg.includes('401') || 
            msg.includes('quota') || 
            msg.includes('billing') ||
            msg.includes('OPENAI_QUOTA_EXCEEDED') ||
            msg.includes('OPENAI_RATE_LIMIT') ||
            msg.includes('RESOURCE_EXHAUSTED') ||
            msg.includes('escaneada')
        ) {
            throw e;
        }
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
        if (Array.isArray(records) && records.length > 0) {
            allRecords.push(...records);
        } else {
            // Only log simple message if it's just an empty page
            console.log(`Page ${start+1}: No records extracted.`);
        }
      } catch (chunkErr) {
        throw chunkErr;
      }

      if (i + chunkPages < totalPages) {
        // Delays
        await sleep(provider === 'GEMINI' ? 3000 : 2000);
      }
    }

    if (allRecords.length === 0) throw new Error('No records extracted from PDF. Check file content or API limits.');
    return allRecords;
  } catch (err: any) {
    if (!err.message?.includes('OPENAI_QUOTA_EXCEEDED')) {
        console.error('PDF Processing Error', JSON.stringify(err));
    }
    throw err;
  }
};
