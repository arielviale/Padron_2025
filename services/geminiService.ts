import { GoogleGenAI, Type, HarmCategory, HarmBlockThreshold } from "@google/genai";
import { PDFDocument } from 'pdf-lib';
import { VoterRecord } from "../types";

const MODEL_NAME = "gemini-2.5-flash";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Helper to handle rate limits with exponential backoff
const generateWithRetry = async (ai: GoogleGenAI, params: any, retries = 0): Promise<any> => {
  try {
    return await ai.models.generateContent(params);
  } catch (error: any) {
    // Check for rate limit errors (429 or RESOURCE_EXHAUSTED)
    const isRateLimit = 
      error.status === 429 || 
      error.code === 429 || 
      error.error?.code === 429 || 
      error.error?.status === "RESOURCE_EXHAUSTED" ||
      (error.message && error.message.includes("429")) || 
      (error.message && error.message.includes("RESOURCE_EXHAUSTED")) ||
      (error.statusText && error.statusText.includes("RESOURCE_EXHAUSTED"));

    if (isRateLimit && retries < 10) {
      // Exponential backoff with higher base for 15 RPM limits
      // 4s, 6s, 9s, 13.5s, 20s, 30s...
      const backoffTime = 4000 * Math.pow(1.5, retries) + (Math.random() * 2000); 
      console.warn(`Gemini Rate Limit Hit (429). Pausing for ${Math.round(backoffTime/1000)}s before retry ${retries + 1}...`);
      await wait(backoffTime);
      return generateWithRetry(ai, params, retries + 1);
    }
    throw error;
  }
};

// Internal function to process a single chunk
const extractDataFromChunk = async (
  apiKey: string,
  base64Pdf: string,
  mimeType: string = "application/pdf"
): Promise<VoterRecord[]> => {
  const ai = new GoogleGenAI({ apiKey });

  const prompt = `
    Analyze the provided document (Padron Electoral/Electoral Roll).
    Extract ALL voter records visible.
    
    Fields:
    - Order Number (NRO. ORDEN)
    - Full Name (LASTNAME, FIRSTNAME)
    - Address
    - ID Type (DOC/Type)
    - ID Number (DOC/Number)
    - Birth Year
    - Voted (Boolean: true if "VOTÓ" or signature present, else false)

    Return a JSON array. Output strictly minified JSON. Do not use Markdown code blocks.
  `;

  try {
    const response = await generateWithRetry(ai, {
      model: MODEL_NAME,
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: mimeType,
                data: base64Pdf,
              },
            },
            {
              text: prompt,
            },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        maxOutputTokens: 8192,
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              orderNumber: { type: Type.STRING },
              fullName: { type: Type.STRING },
              address: { type: Type.STRING },
              idType: { type: Type.STRING },
              idNumber: { type: Type.STRING },
              birthYear: { type: Type.STRING },
              voted: { type: Type.BOOLEAN },
            },
            required: ["orderNumber", "fullName", "address", "idNumber", "birthYear", "voted"],
          },
        },
        safetySettings: [
          {
            category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
            threshold: HarmBlockThreshold.BLOCK_NONE,
          },
          {
            category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
            threshold: HarmBlockThreshold.BLOCK_NONE,
          },
          {
            category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
            threshold: HarmBlockThreshold.BLOCK_NONE,
          },
          {
            category: HarmCategory.HARM_CATEGORY_HARASSMENT,
            threshold: HarmBlockThreshold.BLOCK_NONE,
          },
          {
            category: HarmCategory.HARM_CATEGORY_CIVIC_INTEGRITY,
            threshold: HarmBlockThreshold.BLOCK_NONE,
          }
        ],
      },
    });

    // 1. Try to get text from standard property
    let cleanText = response.text ? response.text.trim() : "";

    // 2. Fallback: Try to extract from candidates if .text is missing
    if (!cleanText && response.candidates?.[0]?.content?.parts) {
      cleanText = response.candidates[0].content.parts
        .map((p: any) => p.text || "")
        .join("")
        .trim();
    }

    if (cleanText) {
      // Remove markdown code blocks
      if (cleanText.startsWith("```json")) {
        cleanText = cleanText.replace(/^```json/, "").replace(/```$/, "");
      } else if (cleanText.startsWith("```")) {
        cleanText = cleanText.replace(/^```/, "").replace(/```$/, "");
      }
      
      try {
        const records: VoterRecord[] = JSON.parse(cleanText);
        return records;
      } catch (parseError) {
        console.warn("JSON Parse Error (First Attempt):", parseError);
        
        // Attempt to repair truncated JSON
        const lastObjectSeparator = cleanText.lastIndexOf("},");
        
        if (lastObjectSeparator !== -1) {
             const salvagedJson = cleanText.substring(0, lastObjectSeparator + 1) + "]";
             try {
                 const salvagedRecords: VoterRecord[] = JSON.parse(salvagedJson);
                 console.log(`Recovered ${salvagedRecords.length} records from truncated response.`);
                 return salvagedRecords;
             } catch (repairError) {
                 console.error("Repair failed:", repairError);
             }
        }
        
        if (cleanText.trim().endsWith("}")) {
            try {
                return JSON.parse(cleanText + "]");
            } catch (e) {}
        }

        const startBracket = cleanText.indexOf("[");
        if (startBracket !== -1 && lastObjectSeparator !== -1 && lastObjectSeparator > startBracket) {
             const subJson = cleanText.substring(startBracket, lastObjectSeparator + 1) + "]";
             try {
                return JSON.parse(subJson);
             } catch(e) {}
        }
        
        console.warn("Falling back to Regex extraction due to JSON failure");
        throw new Error("The extracted data is incomplete or malformed.");
      }
    }
    
    // Check for finish reasons
    const candidate = response.candidates?.[0];
    if (candidate && candidate.finishReason === "MAX_TOKENS") {
        throw new Error("Document chunk too large (Max Tokens Reached).");
    }

    if (candidate && candidate.finishReason !== "STOP") {
       throw new Error(`Gemini finished with reason: ${candidate.finishReason}.`);
    }

    throw new Error("No data returned from Gemini for this chunk.");
  } catch (error: any) {
    console.error("Gemini Chunk Extraction Error:", error);
    throw error;
  }
};

export const extractDataFromPdf = async (
  apiKey: string,
  base64Pdf: string,
  onProgress?: (current: number, total: number) => void
): Promise<VoterRecord[]> => {
  try {
    // Load the PDF Document
    const pdfDoc = await PDFDocument.load(base64Pdf);
    const totalPages = pdfDoc.getPageCount();
    
    // Config: How many pages per request?
    // 2 pages is safe for Flash to avoid output token limits (8k) on dense lists
    const CHUNK_SIZE = 2; 
    let allRecords: VoterRecord[] = [];
    
    console.log(`Starting extraction: ${totalPages} pages total.`);

    for (let i = 0; i < totalPages; i += CHUNK_SIZE) {
      const startPage = i + 1;
      const endPage = Math.min(i + CHUNK_SIZE, totalPages);
      
      // RATE LIMITING DELAY
      // Gemini Free Tier often has ~15 RPM limits. 
      // We enforce a generous delay between chunks.
      if (i > 0) {
          await wait(6000); 
      }

      if (onProgress) {
        onProgress(endPage, totalPages);
      }

      // Create a new document for the chunk
      const newPdf = await PDFDocument.create();
      // copyPages indices are 0-based
      const pageIndices = Array.from({ length: endPage - i }, (_, k) => i + k);
      const copiedPages = await newPdf.copyPages(pdfDoc, pageIndices);
      copiedPages.forEach((page) => newPdf.addPage(page));
      
      const pdfBytes = await newPdf.saveAsBase64();
      
      try {
        console.log(`Processing chunk: pages ${startPage}-${endPage}`);
        const chunkRecords = await extractDataFromChunk(apiKey, pdfBytes);
        allRecords = [...allRecords, ...chunkRecords];
      } catch (chunkError) {
        console.error(`Error processing pages ${startPage}-${endPage}:`, chunkError);
        // We continue processing other chunks even if one fails, to salvage as much data as possible
      }
    }

    if (allRecords.length === 0 && totalPages > 0) {
      throw new Error("Failed to extract any records from the document.");
    }

    return allRecords;

  } catch (error: any) {
    console.error("PDF Processing Error:", error);
    throw new Error(error.message || "Failed to process PDF document.");
  }
};