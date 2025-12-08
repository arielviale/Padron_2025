
import React, { useState, useEffect } from 'react';
import { Upload, AlertCircle, Loader2, Database, ShieldCheck, Trash2, Plus, FileSpreadsheet, Cloud, CloudOff, RefreshCw, Terminal, X, Copy, Check, Settings2 } from 'lucide-react';
import { extractDataFromPdf } from './services/geminiService';
import { parseCsvFile } from './services/csvService';
import { VoterRecord, AppState, ProcessingError, ExtractionStats, AiProvider } from './types';
import { StatsOverview } from './components/StatsOverview';
import { DataTable } from './components/DataTable';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

const SQL_SCHEMA_HELP = `-- EJECUTAR ESTO EN EL SQL EDITOR DE SUPABASE

create table if not exists public.padron_records (
  id uuid default gen_random_uuid() primary key,
  order_number text,
  full_name text,
  address text,
  id_type text,
  id_number text not null,
  birth_year text,
  voted boolean default false,
  inferred_gender text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  
  -- Constraint para evitar duplicados y permitir UPSERT por DNI
  constraint padron_records_id_number_key unique (id_number)
);

-- Habilitar seguridad (Row Level Security)
alter table public.padron_records enable row level security;

-- Política para permitir acceso público (Simplificado para esta demo)
-- NOTA: En producción deberías restringir esto.
create policy "Public Access" on public.padron_records
  for all using (true) with check (true);
`;

const App: React.FC = () => {
  // Credentials State
  const [apiKey, setApiKey] = useState<string>('');
  const [provider, setProvider] = useState<AiProvider>('GEMINI');
  
  const [sbUrl, setSbUrl] = useState<string>('');
  const [sbKey, setSbKey] = useState<string>('');
  const [hasCredentials, setHasCredentials] = useState(false);
  
  // App Logic State
  const [appState, setAppState] = useState<AppState>(AppState.IDLE);
  const [records, setRecords] = useState<VoterRecord[]>([]);
  const [error, setError] = useState<ProcessingError | null>(null);
  const [supabaseClient, setSupabaseClient] = useState<SupabaseClient | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  
  // SQL Help Modal State
  const [showSqlHelp, setShowSqlHelp] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  
  // Batch Processing State
  const [processingQueue, setProcessingQueue] = useState<File[]>([]);
  const [processedFilesCount, setProcessedFilesCount] = useState<number>(0);
  const [totalFilesToProcess, setTotalFilesToProcess] = useState<number>(0);

  // 1. Initialize from Env Vars or LocalStorage on mount
  useEffect(() => {
    // Check Env Vars
    if (process.env.API_KEY) setApiKey(process.env.API_KEY);
    if (process.env.SUPABASE_URL) setSbUrl(process.env.SUPABASE_URL);
    if (process.env.SUPABASE_ANON_KEY) setSbKey(process.env.SUPABASE_ANON_KEY);

    // Check Local Storage for records
    const savedRecords = localStorage.getItem('padron_records');
    if (savedRecords) {
      try {
        const parsed = JSON.parse(savedRecords);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setRecords(parsed);
        }
      } catch (e) {
        console.error("Error loading saved records", e);
      }
    }
    
    // Check Local Storage for credentials (optional, for UX convenience)
    const savedCreds = localStorage.getItem('padron_creds');
    if (savedCreds) {
        const c = JSON.parse(savedCreds);
        if (c.apiKey) setApiKey(c.apiKey);
        if (c.provider) setProvider(c.provider);
        if (c.sbUrl) setSbUrl(c.sbUrl);
        if (c.sbKey) setSbKey(c.sbKey);
    }
  }, []);

  // 2. Initialize Supabase Client whenever credentials change and are valid
  useEffect(() => {
    if (sbUrl.startsWith('http') && sbKey.length > 10) {
        try {
            const client = createClient(sbUrl, sbKey);
            setSupabaseClient(client);
        } catch (e) {
            console.error("Invalid Supabase config");
            setSupabaseClient(null);
        }
    } else {
        setSupabaseClient(null);
    }
  }, [sbUrl, sbKey]);

  // 3. Persist Records
  useEffect(() => {
    localStorage.setItem('padron_records', JSON.stringify(records));
  }, [records]);

  const handleCredentialsSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (apiKey.trim().length > 5) {
      setHasCredentials(true);
      // Save to local storage for convenience
      localStorage.setItem('padron_creds', JSON.stringify({ apiKey, provider, sbUrl, sbKey }));
    }
  };

  const inferGender = (fullName: string): 'M' | 'F' => {
    try {
        const parts = fullName.split(',');
        if (parts.length > 1) {
            const firstName = parts[1].trim().split(' ')[0].toUpperCase();
            return firstName.endsWith('A') ? 'F' : 'M';
        }
    } catch (e) {}
    return 'M';
  };

  const calculateStats = (data: VoterRecord[]): ExtractionStats => {
    const totalRecords = data.length;
    let maleCount = 0;
    let femaleCount = 0;
    
    const genBuckets: Record<string, number> = {
      '1920-1940': 0, '1941-1960': 0, '1961-1980': 0, '1981-2000': 0, '2001+': 0
    };
    
    const idTypes: Record<string, number> = {};
    const streetData: Record<string, { male: number, female: number, total: number }> = {};

    data.forEach(r => {
      const gender = inferGender(r.fullName);
      if (gender === 'F') femaleCount++; else maleCount++;

      const year = parseInt(r.birthYear);
      let genKey = '';
      if (!isNaN(year)) {
        if (year <= 1940) genKey = '1920-1940';
        else if (year <= 1960) genKey = '1941-1960';
        else if (year <= 1980) genKey = '1961-1980';
        else if (year <= 2000) genKey = '1981-2000';
        else genKey = '2001+';
        if (genKey) genBuckets[genKey]++;
      }

      let type = r.idType ? r.idType.toUpperCase().replace(/[^A-Z]/g, '') : 'OTRO';
      if (type.includes('VERDE')) type = 'DNI VERDE';
      else if (type.includes('CELESTE')) type = 'DNI CELESTE';
      else if (type.includes('EA')) type = 'DNI EA';
      else if (type.length < 2) type = 'OTRO';
      idTypes[type] = (idTypes[type] || 0) + 1;

      if (r.address) {
          const street = r.address.replace(/[0-9]/g, '').trim().toUpperCase();
          if (street.length > 2) {
             if (!streetData[street]) streetData[street] = { male: 0, female: 0, total: 0 };
             streetData[street].total++;
             if (gender === 'F') streetData[street].female++; else streetData[street].male++;
          }
      }
    });

    return {
      totalRecords,
      genderSplit: { male: maleCount, female: femaleCount },
      byGeneration: Object.entries(genBuckets).map(([name, total]) => ({ name, total })),
      byIdType: Object.entries(idTypes).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value).slice(0, 5),
      genderByStreet: Object.entries(streetData).map(([name, stats]) => ({ name, ...stats })).sort((a, b) => b.total - a.total).slice(0, 10)
    };
  };

  const uploadToSupabase = async (recordsToUpload: VoterRecord[]) => {
      if (!supabaseClient) return;
      setIsSyncing(true);
      setError(null);
      
      try {
          // 1. Filter out records without ID
          const validRecords = recordsToUpload.filter(r => r.idNumber && r.idNumber.length > 3);

          // 2. Deduplicate records within this batch
          const uniqueBatch = new Map();
          validRecords.forEach(r => {
              const key = r.idNumber.trim(); 
              if (!uniqueBatch.has(key)) {
                  uniqueBatch.set(key, r);
              }
          });
          
          const uniqueRecordsToUpload = Array.from(uniqueBatch.values());

          if (uniqueRecordsToUpload.length === 0) {
              console.warn("No valid unique records to upload.");
              setIsSyncing(false);
              return;
          }

          const rows = uniqueRecordsToUpload.map(r => ({
              order_number: r.orderNumber,
              full_name: r.fullName,
              address: r.address,
              id_type: r.idType,
              id_number: r.idNumber,
              birth_year: r.birthYear,
              voted: r.voted,
              inferred_gender: inferGender(r.fullName)
          }));
          
          const { error } = await supabaseClient.from('padron_records').upsert(rows, { onConflict: 'id_number' });
          
          if (error) {
            if (
                error.message.includes('does not exist') || 
                error.message.includes('schema cache') ||
                error.code === '42P01' 
            ) {
                setShowSqlHelp(true);
                throw new Error("Tabla 'padron_records' no encontrada en Supabase. Ver solución SQL.");
            }
            throw error;
          }
          console.log(`Carga a Supabase exitosa (${rows.length} registros).`);
      } catch (err: any) {
          console.error("Supabase Error:", err);
          setError({ message: "Error Supabase: " + err.message });
      } finally {
          setIsSyncing(false);
      }
  };

  const handleManualSync = () => {
      if (records.length === 0) return;
      uploadToSupabase(records);
  };

  const copySqlToClipboard = () => {
    navigator.clipboard.writeText(SQL_SCHEMA_HELP);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 2000);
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

      if (appState !== AppState.PROCESSING) setAppState(AppState.PROCESSING);

      const file = processingQueue[0];
      let processingSuccess = false;
      
      try {
        let newRecords: VoterRecord[] = [];

        if (file.type === 'text/csv' || file.name.endsWith('.csv')) {
             newRecords = await parseCsvFile(file);
        } else if (file.type === 'application/pdf') {
            const reader = new FileReader();
            const base64String = await new Promise<string>((resolve, reject) => {
                reader.onload = () => resolve((reader.result as string).split(',')[1]);
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
            // PASS PROVIDER HERE
            newRecords = await extractDataFromPdf(apiKey, base64String, provider);
        }

        if (newRecords.length > 0) {
             setRecords(prev => {
                 const updated = [...prev, ...newRecords];
                 return updated;
             });
             // Auto-upload chunk if connected
             if (supabaseClient) {
                 await uploadToSupabase(newRecords);
             }
             processingSuccess = true;
        }
        
      } catch (err: any) {
        console.error(`Error processing file ${file.name}:`, err);
        setError({ message: `Error en archivo: ${file.name}`, details: err.message });
        processingSuccess = false;
      } finally {
        // DELAY STRATEGY FOR RATE LIMITS
        // If Gemini: 4s/12s. If OpenAI: 1s/2s (mostly fast).
        let successDelay = provider === 'GEMINI' ? 4000 : 1000;
        let errorDelay = provider === 'GEMINI' ? 12000 : 2000;
        
        const delay = processingSuccess ? successDelay : errorDelay;
        await new Promise(resolve => setTimeout(resolve, delay));
        
        setProcessedFilesCount(prev => prev + 1);
        setProcessingQueue(prev => prev.slice(1));
      }
    };
    processNextInQueue();
  }, [processingQueue, apiKey, provider, supabaseClient]); 

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const validFiles = Array.from(files).filter((f: File) => 
        f.type === 'application/pdf' || 
        f.type === 'text/csv' || 
        f.name.endsWith('.csv')
    );

    if (validFiles.length === 0) {
      setError({ message: 'Solo se permiten archivos PDF o CSV.' });
      return;
    }
    setError(null);
    setTotalFilesToProcess(prev => prev + validFiles.length);
    setProcessingQueue(prev => [...prev, ...validFiles]);
  };

  const exportToCSV = () => {
    if (records.length === 0) return;
    const headers = ["Orden", "Nombre Completo", "Género", "Dirección", "Tipo DNI", "Número DNI", "Año"];
    const csvContent = [
      headers.join(','),
      ...records.map(r => [
        r.orderNumber, `"${r.fullName}"`, inferGender(r.fullName), `"${r.address}"`, r.idType, r.idNumber, r.birthYear
      ].join(','))
    ].join('\n');
    const blob = new Blob(["\uFEFF" + csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    if (link.download !== undefined) {
      const url = URL.createObjectURL(blob);
      link.setAttribute('href', url);
      link.setAttribute('download', `padron_export.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  };

  const clearSession = () => {
    if (window.confirm("¿Borrar todos los datos locales?")) {
      setRecords([]);
      localStorage.removeItem('padron_records');
      setAppState(AppState.IDLE);
      setError(null);
    }
  };

  const stats = calculateStats(records);
  const batchProgress = totalFilesToProcess > 0 ? Math.round((processedFilesCount / totalFilesToProcess) * 100) : 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="bg-blue-600 p-2 rounded-lg"><ShieldCheck className="w-5 h-5 text-white" /></div>
            <div className="flex flex-col">
                <span className="text-xl font-bold text-slate-900 leading-tight">PadronExtract AI</span>
                <span className="text-xs text-slate-500 font-medium">Inteligencia Electoral</span>
            </div>
          </div>
          {hasCredentials && (
             <div className="flex items-center space-x-4">
                {supabaseClient ? (
                    <div className="flex items-center space-x-1 px-3 py-1 bg-emerald-50 text-emerald-700 rounded-full text-xs font-semibold border border-emerald-100">
                        <Cloud className="w-3 h-3" />
                        <span>Conectado</span>
                    </div>
                ) : (
                    <div className="flex items-center space-x-1 px-3 py-1 bg-slate-100 text-slate-500 rounded-full text-xs font-semibold border border-slate-200">
                        <CloudOff className="w-3 h-3" />
                        <span>Offline</span>
                    </div>
                )}
                {records.length > 0 && (
                    <div className="hidden sm:flex items-center space-x-2 px-3 py-1 bg-blue-50 text-blue-700 rounded-full border border-blue-100 text-xs font-semibold">
                        <Database className="w-3 h-3" />
                        <span>{records.length} Reg.</span>
                    </div>
                )}
             </div>
          )}
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {!hasCredentials ? (
          <div className="flex flex-col items-center justify-center min-h-[60vh]">
            <div className="bg-white p-8 rounded-2xl shadow-xl border border-slate-100 max-w-md w-full">
              <div className="text-center mb-6">
                <div className="bg-blue-50 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                  <ShieldCheck className="w-8 h-8 text-blue-600" />
                </div>
                <h2 className="text-2xl font-bold text-slate-900">Configuración</h2>
                <p className="text-slate-500 mt-2 text-sm">Seleccione el proveedor e ingrese la API Key.</p>
              </div>
              <form onSubmit={handleCredentialsSubmit} className="space-y-4">
                
                {/* PROVIDER SELECTOR */}
                <div>
                     <label className="text-xs font-bold text-slate-700 uppercase flex items-center gap-2 mb-1">
                        <Settings2 className="w-3 h-3" /> Proveedor de IA
                     </label>
                     <div className="grid grid-cols-2 gap-2">
                        <button type="button" 
                            onClick={() => setProvider('GEMINI')}
                            className={`px-4 py-2 text-sm font-medium rounded-lg border transition-all ${provider === 'GEMINI' ? 'bg-blue-50 border-blue-500 text-blue-700 ring-1 ring-blue-500' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                        >
                            Google Gemini
                        </button>
                        <button type="button" 
                            onClick={() => setProvider('OPENAI')}
                            className={`px-4 py-2 text-sm font-medium rounded-lg border transition-all ${provider === 'OPENAI' ? 'bg-teal-50 border-teal-500 text-teal-700 ring-1 ring-teal-500' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                        >
                            OpenAI
                        </button>
                     </div>
                </div>

                <div>
                    <label className="text-xs font-bold text-slate-700 uppercase">
                        {provider === 'GEMINI' ? 'Gemini API Key' : 'OpenAI API Key'} *
                    </label>
                    <input type="password" required className="w-full px-4 py-2 mt-1 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                        value={apiKey} onChange={(e) => setApiKey(e.target.value)} 
                        placeholder={provider === 'GEMINI' ? "Ej: AIzaSy..." : "Ej: sk-proj-..."} />
                    {provider === 'OPENAI' && (
                        <p className="text-[10px] text-slate-400 mt-1">Se usará el modelo GPT-4o para mejor OCR.</p>
                    )}
                </div>
                
                <div className="pt-2 border-t border-slate-100">
                    <label className="text-xs font-bold text-slate-700 uppercase flex items-center gap-2">
                        Supabase URL <span className="text-slate-400 font-normal normal-case">(Opcional)</span>
                    </label>
                    <input type="text" className="w-full px-4 py-2 mt-1 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 outline-none"
                        value={sbUrl} onChange={(e) => setSbUrl(e.target.value)} placeholder="Ej: https://xyz.supabase.co" />
                </div>

                <div>
                    <label className="text-xs font-bold text-slate-700 uppercase flex items-center gap-2">
                        Supabase Key <span className="text-slate-400 font-normal normal-case">(Opcional)</span>
                    </label>
                    <input type="password" className="w-full px-4 py-2 mt-1 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-500 outline-none"
                        value={sbKey} onChange={(e) => setSbKey(e.target.value)} placeholder="Ej: eyJhbGci..." />
                </div>

                <button type="submit" disabled={apiKey.length < 5}
                  className="w-full bg-slate-900 text-white py-2.5 rounded-lg font-medium hover:bg-slate-800 disabled:opacity-50 transition-colors mt-2">
                  Entrar
                </button>
              </form>
            </div>
          </div>
        ) : (
          <>
            {appState === AppState.IDLE && records.length === 0 ? (
              <div className="flex flex-col items-center justify-center min-h-[50vh] animate-fade-in-up">
                <div className="w-full max-w-2xl text-center space-y-6">
                  <h1 className="text-4xl font-bold text-slate-900 tracking-tight">Carga de Datos</h1>
                  <p className="text-lg text-slate-500">
                      Procesando con <span className="font-bold text-slate-700">{provider === 'GEMINI' ? 'Gemini 2.5 Flash' : 'OpenAI GPT-4o'}</span>.
                      <br/>Arrastre archivos PDF del padrón o CSV.
                  </p>
                  
                  <div className="mt-8 relative group max-w-lg mx-auto">
                    <div className="absolute -inset-1 bg-gradient-to-r from-blue-600 to-emerald-600 rounded-2xl blur opacity-25 group-hover:opacity-40 transition duration-200"></div>
                    <label className="relative flex flex-col items-center justify-center w-full h-48 border-2 border-slate-300 border-dashed rounded-xl cursor-pointer bg-white hover:bg-slate-50 transition-all">
                      <div className="flex flex-col items-center justify-center pt-5 pb-6">
                        <Upload className="w-10 h-10 text-slate-400 mb-2" />
                        <p className="text-sm text-slate-700 font-semibold">Seleccionar PDF o CSV</p>
                      </div>
                      <input type="file" className="hidden" accept=".pdf, .csv" multiple onChange={handleFileUpload} />
                    </label>
                  </div>
                </div>
              </div>
            ) : null}

            {appState === AppState.PROCESSING && (
              <div className="flex flex-col items-center justify-center min-h-[50vh]">
                <Loader2 className="w-16 h-16 text-blue-600 animate-spin mb-6" />
                <h3 className="text-xl font-bold text-slate-900">Procesando {processedFilesCount + 1} de {totalFilesToProcess}</h3>
                <p className="text-sm text-slate-500 mt-2">Usando {provider}...</p>
                <div className="mt-4 w-64 h-2 bg-slate-200 rounded-full overflow-hidden">
                    <div className="h-full bg-blue-600 transition-all duration-300" style={{ width: `${batchProgress}%` }}></div>
                </div>
              </div>
            )}

            {(appState === AppState.SUCCESS || (appState === AppState.IDLE && records.length > 0)) && (
              <div className="animate-fade-in space-y-6">
                 {/* Action Bar */}
                 <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200 flex flex-wrap gap-4 justify-between items-center">
                   <div>
                     <h2 className="text-lg font-bold text-slate-900">Análisis de Padrón</h2>
                     <p className="text-slate-500 text-xs">{records.length} votantes identificados</p>
                   </div>
                   
                   <div className="flex items-center gap-2">
                        {supabaseClient && (
                            <button 
                                onClick={handleManualSync} 
                                disabled={isSyncing}
                                className={`flex items-center space-x-2 px-4 py-2 rounded-lg text-xs font-bold transition-colors ${isSyncing ? 'bg-emerald-100 text-emerald-700' : 'bg-emerald-600 text-white hover:bg-emerald-700'}`}
                            >
                                {isSyncing ? <Loader2 className="w-3 h-3 animate-spin"/> : <Cloud className="w-3 h-3" />}
                                <span>{isSyncing ? 'Subiendo...' : 'Sincronizar Nube'}</span>
                            </button>
                        )}
                        <label className="cursor-pointer flex items-center space-x-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-xs font-bold hover:bg-blue-700 transition-colors">
                            <Plus className="w-3 h-3" />
                            <span>Importar Más</span>
                            <input type="file" className="hidden" accept=".pdf, .csv" multiple onChange={handleFileUpload} />
                        </label>
                        <button onClick={clearSession} className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors">
                            <Trash2 className="w-4 h-4" />
                        </button>
                   </div>
                 </div>

                 {error && (
                    <div className="bg-amber-50 border-l-4 border-amber-400 p-4 rounded flex justify-between items-center">
                        <div className="flex items-center gap-2 text-amber-800 text-sm">
                            <AlertCircle className="w-4 h-4" />
                            <span>{error.message}</span>
                        </div>
                        <div className="flex gap-4">
                             {(error.message.includes('Supabase') || error.message.includes('Tabla')) && (
                                 <button onClick={() => setShowSqlHelp(true)} className="text-amber-700 underline text-xs font-bold">
                                     Ver Solución SQL
                                 </button>
                             )}
                             <button onClick={() => setError(null)} className="text-amber-600 hover:text-amber-900 text-xs font-bold">Cerrar</button>
                        </div>
                    </div>
                 )}

                 <StatsOverview stats={stats} />
                 <DataTable data={records} onExport={exportToCSV} />
              </div>
            )}

            {/* Modal de Ayuda SQL */}
            {showSqlHelp && (
              <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
                <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full flex flex-col max-h-[90vh]">
                  <div className="p-6 border-b border-slate-100 flex justify-between items-start">
                    <div className="flex items-start gap-3">
                        <div className="bg-blue-100 p-2 rounded-lg"><Database className="w-6 h-6 text-blue-600" /></div>
                        <div>
                            <h3 className="text-xl font-bold text-slate-900">Configuración de Base de Datos</h3>
                            <p className="text-sm text-slate-500 mt-1">Supabase necesita que crees la tabla antes de subir datos.</p>
                        </div>
                    </div>
                    <button onClick={() => setShowSqlHelp(false)} className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button>
                  </div>
                  
                  <div className="p-6 overflow-y-auto flex-1">
                     <div className="bg-slate-50 rounded-lg p-4 mb-4 text-sm text-slate-700">
                        <ol className="list-decimal pl-5 space-y-2">
                            <li>Ve a tu proyecto en <strong>Supabase</strong>.</li>
                            <li>Abre el <strong>SQL Editor</strong> en el menú lateral.</li>
                            <li>Pega el siguiente código y ejecuta (Run).</li>
                        </ol>
                     </div>

                     <div className="relative group">
                        <pre className="bg-slate-900 text-slate-50 p-4 rounded-lg text-xs font-mono overflow-x-auto custom-scrollbar">
                            {SQL_SCHEMA_HELP}
                        </pre>
                        <button 
                            onClick={copySqlToClipboard}
                            className="absolute top-2 right-2 p-2 bg-white/10 hover:bg-white/20 rounded text-white transition-colors"
                            title="Copiar SQL"
                        >
                            {copiedSql ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                        </button>
                     </div>
                  </div>

                  <div className="p-4 border-t border-slate-100 bg-slate-50 rounded-b-xl flex justify-end">
                      <button 
                        onClick={() => setShowSqlHelp(false)}
                        className="px-4 py-2 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700"
                      >
                        Entendido, ya la creé
                      </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
};

export default App;
