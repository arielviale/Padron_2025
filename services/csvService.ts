import Papa from 'papaparse';
import { VoterRecord } from '../types';

// Helper to normalize header keys to lowercase/trimmed for matching
const normalize = (str: string) => str.toLowerCase().trim().replace(/_/g, ' ').replace(/\./g, '');

export const parseCsvFile = (file: File): Promise<VoterRecord[]> => {
  return new Promise((resolve, reject) => {
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const records: VoterRecord[] = [];
        
        if (!results.data || results.data.length === 0) {
          resolve([]);
          return;
        }

        // Auto-detect columns based on common names
        // We look at the first row keys to create a mapping
        const headers = Object.keys(results.data[0] as object);
        
        const findKey = (candidates: string[]) => {
            return headers.find(h => candidates.some(c => normalize(h).includes(c)));
        };

        const keyMap = {
            orderNumber: findKey(['orden', 'nro orden', 'secuencia']),
            fullName: findKey(['nombre', 'apellido', 'fullname']),
            address: findKey(['direccion', 'domicilio', 'calle', 'lugar']),
            idType: findKey(['tipo', 'clase', 'doc tipo']),
            idNumber: findKey(['dni', 'numero', 'documento', 'id number']),
            birthYear: findKey(['año', 'nacimiento', 'fecha nac', 'clase']),
            // Optional: voted isn't always in CSV, but check anyway
            voted: findKey(['voto', 'sufragio', 'voted'])
        };

        (results.data as any[]).forEach((row) => {
            // Ensure we have at least a name or ID to consider it a valid record
            const fullName = keyMap.fullName ? row[keyMap.fullName] : '';
            const idNumber = keyMap.idNumber ? row[keyMap.idNumber] : '';

            if (fullName || idNumber) {
                records.push({
                    orderNumber: keyMap.orderNumber ? (row[keyMap.orderNumber] || '') : '',
                    fullName: fullName || 'Desconocido',
                    address: keyMap.address ? (row[keyMap.address] || '') : '',
                    idType: keyMap.idType ? (row[keyMap.idType] || '') : 'DNI',
                    idNumber: idNumber || '',
                    birthYear: keyMap.birthYear ? (row[keyMap.birthYear] || '') : '',
                    voted: false // Default to false for CSV imports unless explicitly found
                });
            }
        });

        console.log(`Parsed ${records.length} records from CSV.`);
        resolve(records);
      },
      error: (error: any) => {
        console.error("CSV Parse Error:", error);
        reject(new Error("Failed to parse CSV file."));
      }
    });
  });
};
