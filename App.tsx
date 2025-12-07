
import React, { useState, useEffect } from 'react';
import { Upload, AlertCircle, Loader2, Database, ShieldCheck, Trash2, Plus } from 'lucide-react';
import { extractDataFromPdf } from './services/geminiService';
import { VoterRecord, AppState, ProcessingError, ExtractionStats } from './types';
import { StatsOverview } from './components/StatsOverview';
import { DataTable } from './components/DataTable';
import { createClient } from '@supabase/supabase-js';

// Supabase Init (Will only work if env vars are present)
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY;
const supabase = (supabaseUrl && supabaseKey) ? createClient(supabaseUrl, supabaseKey) : null;

const App: React.FC = () => {
  const [apiKey, setApiKey] = useState<string>('');
  const [appState, setAppState] = useState<AppState>(AppState.IDLE);
  const [records, setRecords] = useState<VoterRecord[]>([]);
  const [error, setError] = useState<ProcessingError | null>(null);
  const [hasApiKey, setHasApiKey] = useState(false);
  
  // Batch Processing State
  const [processingQueue, setProcessingQueue] = useState<File[]>([]);
  const [processedFilesCount, setProcessedFilesCount] = useState<number>(0);
  const [totalFilesToProcess, setTotalFilesToProcess] = useState<number>(0);

  // Initialize API Key from env and Load Data from LocalStorage
  useEffect(() => {
    if (process.env.API_KEY) {
      setApiKey(process.env.API_KEY);
      setHasApiKey(true);
    }

    // Load saved session
    const savedRecords = localStorage.getItem('padron_records');
    if (savedRecords) {
      try {
        const parsed = JSON.parse(savedRecords);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setRecords(parsed);
          setAppState(AppState.SUCCESS);
        }
      } catch (e) {
        console.error("Error loading saved records", e);
      }
    }
  }, []);

  // Save to LocalStorage whenever records change
  useEffect(() => {
    localStorage.setItem('padron_records', JSON.stringify(records));
  }, [records]);

  const handleApiKeySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (apiKey.trim().length > 10) {
      setHasApiKey(true);
    }
  };

  const inferGender = (fullName: string): 'M' | 'F' => {
    // Basic heuristic: Extract first name, check if ends in 'A'
    try {
        const parts = fullName.split(',');
        if (parts.length > 1) {
            const firstName = parts[1].trim().split(' ')[0].toUpperCase();
            return firstName.endsWith('A') ? 'F' : 'M';
        }
    } catch (e) {}
    return 'M'; // Default fallback
  };

  const calculateStats = (data: VoterRecord[]): ExtractionStats => {
    const totalRecords = data.length;
    let maleCount = 0;
    let femaleCount = 0;
    
    // Initialize buckets
    const genBuckets: Record<string, number> = {
      '1920-1940': 0,
      '1941-1960': 0,
      '1961-1980': 0,
      '1981-2000': 0,
      '2001+': 0
    };
    
    const idTypes: Record<string, number> = {};
    const streetData: Record<string, { male: number, female: number, total: number }> = {};

    data.forEach(r => {
      // Gender Inference
      const gender = inferGender(r.fullName);
      if (gender === 'F') femaleCount++; else maleCount++;

      // Generations
      const year = parseInt(r.birthYear);
      let genKey = '';
      if (!isNaN(year)) {
        if (year <= 1940) genKey = '1920-1940';
        else if (year <= 1960) genKey = '1941-1960';
        else if (year <= 1980) genKey = '1961-1980';
        else if (year <= 2000) genKey = '1981-2000';
        else genKey = '2001+';
        
        if (genKey) {
            genBuckets[genKey]++;
        }
      }

      // ID Types
      let type = r.idType ? r.idType.toUpperCase().replace(/[^A-Z]/g, '') : 'OTRO';
      if (type.includes('VERDE')) type = 'DNI VERDE';
      else if (type.includes('CELESTE')) type = 'DNI CELESTE';
      else if (type.includes('EA')) type = 'DNI EA';
      else if (type.includes('LIBRETA')) type = 'LIBRETA';
      else if (type.length < 2) type = 'OTRO';
      
      idTypes[type] = (idTypes[type] || 0) + 1;

      // Address Clustering
      if (r.address) {
          const street = r.address.replace(/[0-9]/g, '').trim().toUpperCase();
          if (street.length > 2) {
             if (!streetData[street]) streetData[street] = { male: 0, female: 0, total: 0 };
             streetData[street].total++;
             if (gender === 'F') streetData[street].female++;
             else streetData[street].male++;
          }
      }
    });

    // Format Generations
    const byGeneration = Object.entries(genBuckets).map(([name, total]) => ({ 
        name, 
        total
    }));

    // Format ID Types
    const byIdType = Object.entries(idTypes)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);

    // Format Gender by Street (Top 10)
    const genderByStreet = Object.entries(streetData)
      .map(([name, stats]) => ({ name, ...stats }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 10);

    return {
      totalRecords,
      genderSplit: { male: maleCount, female: femaleCount },
      byGeneration,
      byIdType,
      genderByStreet
    };
  };

  // Upload to Supabase helper
  const uploadToSupabase = async (newRecords: VoterRecord[]) => {
      if (!supabase) return;
      try {
          // Map to snake_case if your DB uses it, or keep as is if JSONB or matching columns
          const rows = newRecords.map(r => ({
              order_number: r.orderNumber,
              full_name: r.fullName,
              address: r.address,
              id_type: r.idType,
              id_number: r.idNumber,
              birth_year: r.birthYear,
              voted: r.voted,
              inferred_gender: inferGender(r.fullName)
          }));
          
          const { error } = await supabase.from('padron_records').upsert(rows, { onConflict: 'id_number' });
          if (error) console.error("Supabase Upload Error:", error);
          else console.log("Uploaded batch to Supabase");
      } catch (err) {
          console.error("Supabase Error:", err);
      }
  };

  // Main processing loop
  useEffect(() => {
    const processNextInQueue = async () => {
      if (processingQueue.length === 0) {
        if (appState === AppState.PROCESSING) {
          setAppState(AppState.SUCCESS);
          setProcessedFilesCount(0);
          setTotalFilesToProcess(0);
        }
        return;
      }

      if (appState !== AppState.PROCESSING) {
        setAppState(AppState.PROCESSING);
      }

      const file = processingQueue[0];
      
      try {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        
        reader.onload = async () => {
          const base64String = (reader.result as string).split(',')[1];
          try {
            const newRecords = await extractDataFromPdf(apiKey, base64String);
            setRecords(prev => [...prev, ...newRecords]);
            
            // Trigger background upload
            uploadToSupabase(newRecords);

            setProcessedFilesCount(prev => prev + 1);
            setProcessingQueue(prev => prev.slice(1));
          } catch (err: any) {
            console.error(`Error processing file ${file.name}:`, err);
            setError({ message: `Error en archivo: ${file.name}`, details: err.message });
            setProcessingQueue(prev => prev.slice(1));
          }
        };
        reader.onerror = () => {
           setProcessingQueue(prev => prev.slice(1));
        };
      } catch (e) {
        setProcessingQueue(prev => prev.slice(1));
      }
    };
    processNextInQueue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processingQueue, apiKey]);

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const pdfFiles = Array.from(files).filter((f: File) => f.type === 'application/pdf');
    if (pdfFiles.length === 0) {
      setError({ message: 'Solo se permiten archivos PDF.' });
      return;
    }
    setError(null);
    setTotalFilesToProcess(prev => prev + pdfFiles.length);
    setProcessingQueue(prev => [...prev, ...pdfFiles]);
  };

  const exportToCSV = () => {
    if (records.length === 0) return;
    const headers = ["Orden", "Nombre Completo", "Género (Inferido)", "Dirección", "Tipo DNI", "Número DNI", "Año Nacimiento"];
    const csvContent = [
      headers.join(','),
      ...records.map(r => [
        r.orderNumber, 
        `"${r.fullName}"`, 
        inferGender(r.fullName) === 'F' ? 'Femenino' : 'Masculino',
        `"${r.address}"`, 
        r.idType, 
        r.idNumber, 
        r.birthYear
      ].join(','))
    ].join('\n');
    const blob = new Blob(["\uFEFF" + csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    if (link.download !== undefined) {
      const url = URL.createObjectURL(blob);
      link.setAttribute('href', url);
      link.setAttribute('download', `padron_acumulado_${records.length}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  };

  const clearSession = () => {
    if (window.confirm("¿Estás seguro de borrar todos los datos acumulados?")) {
      setRecords([]);
      localStorage.removeItem('padron_records');
      setAppState(AppState.IDLE);
      setError(null);
      setProcessedFilesCount(0);
      setTotalFilesToProcess(0);
    }
  };

  const stats = calculateStats(records);
  const batchProgress = totalFilesToProcess > 0 
    ? Math.round((processedFilesCount / totalFilesToProcess) * 100) 
    : 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="bg-blue-600 p-2 rounded-lg">
              <ShieldCheck className="w-5 h-5 text-white" />
            </div>
            <div className="flex flex-col">
                <span className="text-xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-slate-900 to-slate-700 leading-tight">
                PadronExtract AI
                </span>
                <span className="text-xs text-slate-500 font-medium">Inteligencia Electoral</span>
            </div>
          </div>
          {hasApiKey && (
             <div className="flex items-center space-x-4">
                {records.length > 0 && (
                    <div className="hidden sm:flex items-center space-x-2 px-3 py-1 bg-blue-50 text-blue-700 rounded-full border border-blue-100 text-xs font-semibold">
                        <Database className="w-3 h-3" />
                        <span>{records.length} Registros</span>
                    </div>
                )}
             </div>
          )}
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {!hasApiKey && (
          <div className="flex flex-col items-center justify-center min-h-[60vh]">
            <div className="bg-white p-8 rounded-2xl shadow-xl border border-slate-100 max-w-md w-full">
              <div className="text-center mb-6">
                <div className="bg-blue-50 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                  <ShieldCheck className="w-8 h-8 text-blue-600" />
                </div>
                <h2 className="text-2xl font-bold text-slate-900">Bienvenido</h2>
                <p className="text-slate-500 mt-2">Ingrese su API Key para iniciar.</p>
              </div>
              <form onSubmit={handleApiKeySubmit} className="space-y-4">
                <input
                    type="password"
                    className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none"
                    placeholder="Pegar API Key aquí..."
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                />
                <button
                  type="submit"
                  disabled={apiKey.length < 10}
                  className="w-full bg-slate-900 text-white py-2.5 rounded-lg font-medium hover:bg-slate-800 disabled:opacity-50 transition-colors"
                >
                  Conectar
                </button>
              </form>
            </div>
          </div>
        )}

        {hasApiKey && (
          <>
            {appState === AppState.IDLE && records.length === 0 && (
              <div className="flex flex-col items-center justify-center min-h-[50vh] animate-fade-in-up">
                <div className="w-full max-w-2xl text-center space-y-6">
                  <h1 className="text-4xl font-bold text-slate-900 tracking-tight">
                    Carga de Hojas del Padrón
                  </h1>
                  <p className="text-lg text-slate-500">
                    Sube las hojas individuales (PDF). El sistema consolidará la información automáticamente.
                  </p>
                  
                  <div className="mt-8 relative group">
                    <div className="absolute -inset-1 bg-gradient-to-r from-blue-600 to-indigo-600 rounded-2xl blur opacity-25 group-hover:opacity-40 transition duration-200"></div>
                    <label className="relative flex flex-col items-center justify-center w-full h-64 border-2 border-slate-300 border-dashed rounded-xl cursor-pointer bg-white hover:bg-slate-50 transition-all">
                      <div className="flex flex-col items-center justify-center pt-5 pb-6">
                        <Upload className="w-12 h-12 text-blue-500 mb-4" />
                        <p className="mb-2 text-sm text-slate-700 font-semibold">
                          Selecciona archivos PDF
                        </p>
                        <p className="text-xs text-slate-500">
                          Soporta carga masiva
                        </p>
                      </div>
                      <input type="file" className="hidden" accept="application/pdf" multiple onChange={handleFileUpload} />
                    </label>
                  </div>
                </div>
              </div>
            )}

            {appState === AppState.PROCESSING && (
              <div className="flex flex-col items-center justify-center min-h-[50vh]">
                <div className="relative">
                    <Loader2 className="w-20 h-20 text-blue-600 animate-spin" />
                    <div className="absolute inset-0 flex items-center justify-center text-xs font-bold text-blue-600">
                        {batchProgress}%
                    </div>
                </div>
                <h3 className="text-2xl font-bold text-slate-900 mt-6">Procesando Lote...</h3>
                <p className="text-slate-500 mt-2 text-lg">
                  Analizando hoja {processedFilesCount + 1} de {totalFilesToProcess}
                </p>
                <div className="mt-8 w-96 max-w-full bg-slate-100 rounded-xl p-4 border border-slate-200">
                    <div className="w-full h-3 bg-slate-200 rounded-full overflow-hidden">
                        <div className="h-full bg-blue-600 transition-all duration-500 ease-out" style={{ width: `${batchProgress}%` }}></div>
                    </div>
                </div>
              </div>
            )}

            {(appState === AppState.SUCCESS || (appState === AppState.IDLE && records.length > 0)) && (
              <div className="animate-fade-in space-y-8">
                 
                 <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200 flex flex-col md:flex-row justify-between items-center gap-4">
                   <div>
                     <h2 className="text-xl font-bold text-slate-900">Dashboard Electoral</h2>
                     <p className="text-slate-500 text-sm">
                        Base de datos activa con {records.length} registros.
                     </p>
                   </div>
                   
                   <div className="flex items-center gap-3 w-full md:w-auto">
                        <label className="cursor-pointer flex items-center space-x-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors shadow-sm">
                            <Plus className="w-4 h-4" />
                            <span>Agregar Hojas</span>
                            <input type="file" className="hidden" accept="application/pdf" multiple onChange={handleFileUpload} />
                        </label>
                        <button onClick={clearSession} className="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors" title="Borrar todo">
                            <Trash2 className="w-5 h-5" />
                        </button>
                   </div>
                 </div>

                 {error && (
                    <div className="bg-amber-50 border-l-4 border-amber-400 p-4 rounded-r-lg flex items-start gap-3">
                        <AlertCircle className="w-5 h-5 text-amber-600 mt-0.5" />
                        <div>
                            <p className="text-sm text-amber-700">{error.message}</p>
                        </div>
                        <button onClick={() => setError(null)} className="ml-auto text-amber-600 hover:text-amber-800"><ShieldCheck className="w-4 h-4" /></button>
                    </div>
                 )}

                 <StatsOverview stats={stats} />
                 
                 <div className="mt-8">
                    <DataTable data={records} onExport={exportToCSV} />
                 </div>
              </div>
            )}
            
            {appState === AppState.ERROR && records.length === 0 && (
                <div className="flex flex-col items-center justify-center min-h-[50vh]">
                    <div className="bg-red-50 p-6 rounded-full mb-6"><AlertCircle className="w-12 h-12 text-red-600" /></div>
                    <h3 className="text-xl font-semibold text-slate-900">Error Crítico</h3>
                    <p className="text-slate-500 mt-2 max-w-md text-center">{error?.message}</p>
                    <button onClick={clearSession} className="mt-8 px-6 py-2 bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors">Reiniciar</button>
                </div>
            )}
          </>
        )}
      </main>
    </div>
  );
};

export default App;