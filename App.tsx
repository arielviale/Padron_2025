import React, { useState, useEffect } from 'react';
import { Upload, AlertCircle, Loader2, Database, ShieldCheck, Trash2, Plus, FileSpreadsheet, Cloud, CloudOff, RefreshCw, Terminal, X, Copy, Check, Settings2, LogOut, History, Clock, Globe } from 'lucide-react';
import { extractDataFromPdf } from './services/geminiService';
import { parseCsvFile } from './services/csvService';
import { VoterRecord, AppState, ProcessingError, ExtractionStats, AiProvider, ProcessedFile } from './types';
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
  const [geminiKey, setGeminiKey] = useState<string>('');
  const [openaiKey, setOpenaiKey] = useState<string>('');
  const [perplexityKey, setPerplexityKey] = useState<string>('');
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
  
  // History State
  const [fileHistory, setFileHistory] = useState<ProcessedFile[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  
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
    if (process.env.API_KEY) setGeminiKey(process.env.API_KEY);
    if (process.env.OPENAI_API_KEY) setOpenaiKey(process.env.OPENAI_API_KEY);
    if (process.env.PERPLEXITY_API_KEY) setPerplexityKey(process.env.PERPLEXITY_API_KEY);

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
    
    // Check Local Storage for History
    const savedHistory = localStorage.getItem('padron_file_history');
    if (savedHistory) {
      try {
        const parsed = JSON.parse(savedHistory);
        if (Array.isArray(parsed)) setFileHistory(parsed);
      } catch (e) {}
    }
    
    // Check Local Storage for credentials
    const savedCreds = localStorage.getItem('padron_creds');
    if (savedCreds) {
        try {
            const c = JSON.parse(savedCreds);
            if (c.geminiKey) setGeminiKey(c.geminiKey);
            else if (c.apiKey && !c.openaiKey && !c.perplexityKey) setGeminiKey(c.apiKey); // Legacy fallback
            
            if (c.openaiKey) setOpenaiKey(c.openaiKey);
            if (c.perplexityKey) setPerplexityKey(c.perplexityKey);
            if (c.provider) setProvider(c.provider);
            if (c.sbUrl) setSbUrl(c.sbUrl);
            if (c.sbKey) setSbKey(c.sbKey);
        } catch(e) {}
    }
  }, []);

  // 2. Initialize Supabase Client (Robust Connection Logic)
  useEffect(() => {
    // Clean inputs for logic usage
    let url = sbUrl ? sbUrl.trim() : '';
    const key = sbKey ? sbKey.trim() : '';

    // Auto-fix missing protocol
    if (url && !url.startsWith('http')) {
        url = `https://${url}`;
    }

    if (url.startsWith('http') && key.length > 20) {
        try {
            const client = createClient(url, key);
            setSupabaseClient(client);
        } catch (e) {
            console.error("Invalid Supabase config:", e);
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

  // 4. Persist History
  useEffect(() => {
    localStorage.setItem('padron_file_history', JSON.stringify(fileHistory));
  }, [fileHistory]);

  const handleCredentialsSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    let activeKey = '';
    
    if (provider === 'GEMINI') activeKey = geminiKey.trim();
    else if (provider === 'OPENAI') activeKey = openaiKey.trim();
    else if (provider === 'PERPLEXITY') activeKey = perplexityKey.trim();
    
    // Auto-fix Supabase URL for storage if needed
    let cleanSbUrl = sbUrl.trim();
    if (cleanSbUrl && !cleanSbUrl.startsWith('http')) {
        cleanSbUrl = `https://${cleanSbUrl}`;
        setSbUrl(cleanSbUrl); // Update state to reflect fix in UI
    }

    if (activeKey.length > 5) {
      setHasCredentials(true);
      localStorage.setItem('padron_creds', JSON.stringify({ 
          geminiKey: geminiKey.trim(), 
          openaiKey: openaiKey.trim(), 
          perplexityKey: perplexityKey.trim(),
          provider, 
          sbUrl: cleanSbUrl, 
          sbKey: sbKey.trim() 
      }));
    } else {
        alert("Por favor ingrese una API Key válida para el proveedor seleccionado.");
    }
  };

  const logout = () => {
      setHasCredentials(false);
      setAppState(AppState.IDLE);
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
      const gender = r.inferredGender || inferGender(r.fullName);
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
      if (!supabaseClient) {
          setError({ message: "No conectado a Supabase", details: "Configura la URL y API Key en el menú de inicio." });
          return;
      }
      
      setIsSyncing(true);
      setError(null);
      
      try {
          // 1. Data Prep & Sanitization
          const validRecords = recordsToUpload.filter(r => r.idNumber && r.idNumber.length > 3);
          
          // Deduplicate by ID
          const uniqueBatch = new Map();
          validRecords.forEach(r => {
              // Normalize ID: Remove dots, spaces
              const cleanId = r.idNumber.replace(/[^0-9]/g, '');
              if (cleanId && !uniqueBatch.has(cleanId)) {
                  uniqueBatch.set(cleanId, { ...r, idNumber: cleanId }); // Use clean ID
              }
          });
          
          const uniqueRecordsToUpload = Array.from(uniqueBatch.values());
          if (uniqueRecordsToUpload.length === 0) {
              alert("No se encontraron registros con DNI válido para subir.");
              setIsSyncing(false);
              return;
          }

          // 2. Batch Upload (Chunking) to avoid Payload Too Large or Timeouts
          const BATCH_SIZE = 100;
          const batches = [];
          for (let i = 0; i < uniqueRecordsToUpload.length; i += BATCH_SIZE) {
              batches.push(uniqueRecordsToUpload.slice(i, i + BATCH_SIZE));
          }

          console.log(`Starting upload: ${uniqueRecordsToUpload.length} records in ${batches.length} batches.`);

          for (let i = 0; i < batches.length; i++) {
              const batch = batches[i];
              const rows = batch.map(r => ({
                  order_number: r.orderNumber,
                  full_name: r.fullName,
                  address: r.address,
                  id_type: r.idType,
                  id_number: r.idNumber, // Already cleaned
                  birth_year: r.birthYear,
                  voted: r.voted,
                  inferred_gender: r.inferredGender || inferGender(r.fullName)
              }));

              const { error } = await supabaseClient
                  .from('padron_records')
                  .upsert(rows, { onConflict: 'id_number' });

              if (error) throw error;
          }
          
          alert(`✅ Sincronización completada: ${uniqueRecordsToUpload.length} registros actualizados en la nube.`);

      } catch (err: any) {
          console.error("Supabase Sync Error:", err);
          const rawMsg = err.message || (typeof err === 'object' ? JSON.stringify(err) : String(err));
          
          let friendlyMsg = "Error al sincronizar";
          let details = rawMsg;

          if (rawMsg.includes('does not exist') || rawMsg.includes('42P01')) {
              friendlyMsg = "Tabla no encontrada";
              details = "La tabla 'padron_records' no existe. Ejecuta el script SQL sugerido.";
              setShowSqlHelp(true);
          } else if (rawMsg.includes('fetch') || rawMsg.includes('Failed to fetch')) {
               friendlyMsg = "Error de Conexión";
               details = "No se pudo conectar con Supabase. Verifica tu URL.";
          }

          setError({ message: friendlyMsg, details: details });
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

  // Add file processing success to history
  const addToHistory = (file: File, count: number) => {
    const newItem: ProcessedFile = {
        name: file.name,
        size: file.size,
        processedAt: new Date().toISOString(),
        recordCount: count
    };
    setFileHistory(prev => [newItem, ...prev]);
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
      
      let currentKey = '';
      if (provider === 'GEMINI') currentKey = geminiKey.trim();
      else if (provider === 'OPENAI') currentKey = openaiKey.trim();
      else if (provider === 'PERPLEXITY') currentKey = perplexityKey.trim();
      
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
            newRecords = await extractDataFromPdf(currentKey, base64String, provider);
        }

        if (newRecords.length > 0) {
             setRecords(prev => [...prev, ...newRecords]);
             addToHistory(file, newRecords.length); // Add to history on success

             if (supabaseClient) {
                 await uploadToSupabase(newRecords);
             }
             processingSuccess = true;
        }
        
      } catch (err: any) {
        // IMPROVED ERROR PARSING
        let rawMsg = '';
        if (typeof err === 'string') {
             rawMsg = err;
        } else if (err.error && err.error.message) {
             // Handle Google API Error Structure
             rawMsg = JSON.stringify(err);
        } else if (err.message) {
             rawMsg = err.message;
        } else {
             rawMsg = JSON.stringify(err);
        }
        
        // Try to decode if it looks like a JSON string error (from logs)
        if (rawMsg.startsWith('{') && (rawMsg.includes('"status":') || rawMsg.includes('"code":'))) {
            try {
                const parsedObj = JSON.parse(rawMsg);
                if (parsedObj.name && parsedObj.status) {
                   rawMsg = `Error ${parsedObj.status} (${parsedObj.name})`;
                } else if (parsedObj.error) {
                    // Google format {"error": {"code": 429, "status": "RESOURCE_EXHAUSTED"}}
                    rawMsg = JSON.stringify(parsedObj.error);
                }
            } catch(e) {}
        }
        
        console.error(`Error processing file ${file.name}:`, rawMsg);
        
        let userMessage = `Error en archivo: ${file.name}`;
        let details = rawMsg;
        let isFatal = false;
        let isRateLimit = false;

        if (rawMsg.includes('OPENAI_QUOTA_EXCEEDED')) {
            userMessage = "Límite de cuota excedido (OpenAI/Perplexity)";
            details = "Tu cuenta se quedó sin créditos. Por favor revisa tu facturación.";
            isFatal = true;
        } else if (rawMsg.includes('API key') || rawMsg.includes('401') || rawMsg.includes('Incorrect API key') || rawMsg.includes('Auth Error')) {
            userMessage = "Error de Autenticación";
            details = "La API Key no es válida. Por favor configúrala nuevamente.";
            isFatal = true;
        } else if (
            rawMsg.includes('429') || 
            rawMsg.includes('quota') || 
            rawMsg.includes('RESOURCE_EXHAUSTED') || 
            rawMsg.includes('LimitExceeded')
        ) {
             userMessage = "Límite de Cuota/Velocidad Excedido";
             details = "La API está saturada o sin cuota (429/Resource Exhausted). Espera o usa otra Key.";
             isRateLimit = true;
             // If it is resource exhausted, often fatal for the session
             if (rawMsg.includes('RESOURCE_EXHAUSTED')) isFatal = true;
        } else if (rawMsg.includes('escaneada')) {
             userMessage = "Formato no soportado por IA seleccionada";
             details = rawMsg; // "El archivo parece ser una imagen..."
        }

        setError({ message: userMessage, details: details });
        processingSuccess = false;
        
        if (isFatal) {
            setProcessingQueue([]); 
            return; 
        }
        // If it's a rate limit error that bubbled up despite retries, we likely need a much longer pause
        if (isRateLimit) {
            await new Promise(resolve => setTimeout(resolve, 15000));
        }
      } finally {
        // Delay between files
        let successDelay = provider === 'GEMINI' ? 4000 : 2500;
        let errorDelay = provider === 'GEMINI' ? 15000 : 30000;
        
        const delay = processingSuccess ? successDelay : errorDelay;
        await new Promise(resolve => setTimeout(resolve, delay));
        
        setProcessedFilesCount(prev => prev + 1);
        setProcessingQueue(prev => prev.slice(1));
      }
    };
    processNextInQueue();
  }, [processingQueue, geminiKey, openaiKey, perplexityKey, provider, supabaseClient]); 

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const validFiles: File[] = (Array.from(files) as File[]).filter((f: File) => 
        f.type === 'application/pdf' || 
        f.type === 'text/csv' || 
        f.name.endsWith('.csv')
    );

    if (validFiles.length === 0) {
      setError({ message: 'Solo se permiten archivos PDF o CSV.' });
      return;
    }

    // Check History for duplicates
    const filesToProcess: File[] = [];
    let duplicateCount = 0;

    validFiles.forEach(file => {
        const isDuplicate = fileHistory.some(h => h.name === file.name && h.size === file.size);
        if (isDuplicate) {
            duplicateCount++;
        }
    });

    if (duplicateCount > 0) {
        const confirmMsg = duplicateCount === 1 
            ? "Se detectó 1 archivo que ya fue procesado anteriormente. ¿Deseas procesarlo de nuevo?"
            : `Se detectaron ${duplicateCount} archivos que ya fueron procesados. ¿Deseas procesarlos de nuevo?`;
        
        if (window.confirm(confirmMsg)) {
            filesToProcess.push(...validFiles);
        } else {
            validFiles.forEach(file => {
                const isDuplicate = fileHistory.some(h => h.name === file.name && h.size === file.size);
                if (!isDuplicate) filesToProcess.push(file);
            });
        }
    } else {
        filesToProcess.push(...validFiles);
    }

    if (filesToProcess.length === 0) return;

    setError(null);
    setTotalFilesToProcess(prev => prev + filesToProcess.length);
    setProcessingQueue(prev => [...prev, ...filesToProcess]);
  };

  const exportToCSV = () => {
    if (records.length === 0) return;
    const headers = ["Orden", "Nombre Completo", "Género", "Dirección", "Tipo DNI", "Número DNI", "Año"];
    const csvContent = [
      headers.join(','),
      ...records.map(r => [
        r.orderNumber, `"${r.fullName}"`, r.inferredGender || inferGender(r.fullName), `"${r.address}"`, r.idType, r.idNumber, r.birthYear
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
    if (window.confirm("¿Borrar datos y historial local?")) {
      setRecords([]);
      setFileHistory([]);
      localStorage.removeItem('padron_records');
      localStorage.removeItem('padron_file_history');
      setAppState(AppState.IDLE);
      setError(null);
    }
  };

  const stats = calculateStats(records);
  const batchProgress = totalFilesToProcess > 0 ? Math.round((processedFilesCount / totalFilesToProcess) * 100) : 0;
  
  const getProviderDisplayName = (p: AiProvider) => {
      switch(p) {
          case 'GEMINI': return 'Gemini 2.5 Flash';
          case 'OPENAI': return 'OpenAI GPT-4o';
          case 'PERPLEXITY': return 'Perplexity Sonar';
          default: return p;
      }
  };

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
                    <div className="flex items-center space-x-1 px-3 py-1 bg-slate-100 text-slate-500 rounded-full text-xs font-semibold border border-slate-200" title="Verifique la URL y Key">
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
                <div>
                     <label className="text-xs font-bold text-slate-700 uppercase flex items-center gap-2 mb-1">
                        <Settings2 className="w-3 h-3" /> Proveedor de IA
                     </label>
                     <div className="grid grid-cols-3 gap-2">
                        <button type="button" 
                            onClick={() => setProvider('GEMINI')}
                            className={`px-2 py-2 text-xs font-medium rounded-lg border transition-all ${provider === 'GEMINI' ? 'bg-blue-50 border-blue-500 text-blue-700 ring-1 ring-blue-500' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                        >
                            Gemini
                        </button>
                        <button type="button" 
                            onClick={() => setProvider('OPENAI')}
                            className={`px-2 py-2 text-xs font-medium rounded-lg border transition-all ${provider === 'OPENAI' ? 'bg-teal-50 border-teal-500 text-teal-700 ring-1 ring-teal-500' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                        >
                            OpenAI
                        </button>
                         <button type="button" 
                            onClick={() => setProvider('PERPLEXITY')}
                            className={`px-2 py-2 text-xs font-medium rounded-lg border transition-all ${provider === 'PERPLEXITY' ? 'bg-cyan-50 border-cyan-600 text-cyan-800 ring-1 ring-cyan-600' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                        >
                            Perplexity
                        </button>
                     </div>
                </div>

                {provider === 'GEMINI' && (
                     <div className="animate-fade-in">
                        <label className="text-xs font-bold text-slate-700 uppercase">Gemini API Key *</label>
                        <input type="password" required={provider === 'GEMINI'} className="w-full px-4 py-2 mt-1 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                            value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} 
                            placeholder="Ej: AIzaSy..." />
                    </div>
                )}
                
                {provider === 'OPENAI' && (
                    <div className="animate-fade-in">
                        <label className="text-xs font-bold text-slate-700 uppercase">OpenAI API Key *</label>
                        <input type="password" required={provider === 'OPENAI'} className="w-full px-4 py-2 mt-1 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-teal-500 outline-none"
                            value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} 
                            placeholder="Ej: sk-proj-..." />
                        <p className="text-[10px] text-slate-400 mt-1">Se requiere acceso a GPT-4o.</p>
                    </div>
                )}
                
                 {provider === 'PERPLEXITY' && (
                    <div className="animate-fade-in">
                        <label className="text-xs font-bold text-slate-700 uppercase">Perplexity API Key *</label>
                        <input type="password" required={provider === 'PERPLEXITY'} className="w-full px-4 py-2 mt-1 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-cyan-600 outline-none"
                            value={perplexityKey} onChange={(e) => setPerplexityKey(e.target.value)} 
                            placeholder="Ej: pplx-..." />
                        <p className="text-[10px] text-slate-400 mt-1">Se usará el modelo Sonar.</p>
                    </div>
                )}
                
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

                <button type="submit"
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
                      Procesando con <span className="font-bold text-slate-700">{getProviderDisplayName(provider)}</span>.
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

                  <div className="mt-6 flex justify-center gap-4">
                      {fileHistory.length > 0 && (
                          <button onClick={() => setShowHistory(true)} className="flex items-center space-x-2 text-xs text-blue-600 bg-blue-50 px-3 py-1.5 rounded-full hover:bg-blue-100 transition-colors">
                              <History className="w-3 h-3" /> <span>Ver Historial ({fileHistory.length})</span>
                          </button>
                      )}
                      <button onClick={logout} className="flex items-center space-x-2 text-xs text-slate-400 hover:text-slate-600 px-3 py-1.5">
                         <LogOut className="w-3 h-3" /> <span>Cambiar Credenciales</span>
                      </button>
                  </div>
                </div>
              </div>
            ) : null}

            {appState === AppState.PROCESSING && (
              <div className="flex flex-col items-center justify-center min-h-[50vh]">
                <Loader2 className="w-16 h-16 text-blue-600 animate-spin mb-6" />
                <h3 className="text-xl font-bold text-slate-900">Procesando {processedFilesCount + 1} de {totalFilesToProcess}</h3>
                <p className="text-sm text-slate-500 mt-2">Usando {getProviderDisplayName(provider)}...</p>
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
                        {fileHistory.length > 0 && (
                            <button 
                                onClick={() => setShowHistory(true)}
                                className="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                                title="Ver Historial"
                            >
                                <History className="w-4 h-4" />
                            </button>
                        )}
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
                        <button onClick={clearSession} className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors" title="Borrar todo">
                            <Trash2 className="w-4 h-4" />
                        </button>
                        <button onClick={logout} className="p-2 text-slate-400 hover:text-slate-600 rounded-lg transition-colors" title="Cerrar Sesión">
                            <LogOut className="w-4 h-4" />
                        </button>
                   </div>
                 </div>

                 {error && (
                    <div className="bg-amber-50 border-l-4 border-amber-400 p-4 rounded flex justify-between items-center">
                        <div className="flex items-center gap-2 text-amber-800 text-sm">
                            <AlertCircle className="w-4 h-4" />
                            <div className="flex flex-col">
                                <span className="font-bold">{error.message}</span>
                                <span className="text-xs opacity-90">{error.details}</span>
                            </div>
                        </div>
                        <div className="flex gap-4 items-center">
                             {(error.message.includes('Supabase') || error.message.includes('Tabla')) && (
                                 <button onClick={() => setShowSqlHelp(true)} className="text-amber-700 underline text-xs font-bold">
                                     Ver Solución SQL
                                 </button>
                             )}
                             {(error.message.includes('cuota') || error.message.includes('Autenticación') || error.message.includes('Resource Exhausted')) && (
                                 <button onClick={logout} className="bg-white border border-amber-300 px-3 py-1 rounded text-amber-800 text-xs font-bold hover:bg-amber-50">
                                     Cambiar Configuración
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

            {/* Modal Historial */}
            {showHistory && (
                <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
                    <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full flex flex-col max-h-[80vh]">
                        <div className="p-5 border-b border-slate-100 flex justify-between items-center">
                            <h3 className="font-bold text-slate-900 flex items-center gap-2">
                                <Clock className="w-4 h-4 text-slate-500" /> Historial de Archivos
                            </h3>
                            <button onClick={() => setShowHistory(false)}><X className="w-5 h-5 text-slate-400" /></button>
                        </div>
                        <div className="p-0 overflow-y-auto flex-1 custom-scrollbar">
                            {fileHistory.length === 0 ? (
                                <div className="p-8 text-center text-slate-400 text-sm">No hay archivos procesados aún.</div>
                            ) : (
                                <table className="w-full text-sm text-left">
                                    <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
                                        <tr>
                                            <th className="px-4 py-3">Archivo</th>
                                            <th className="px-4 py-3 text-right">Registros</th>
                                            <th className="px-4 py-3 text-right">Fecha</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-50">
                                        {fileHistory.map((file, i) => (
                                            <tr key={i} className="hover:bg-slate-50/50">
                                                <td className="px-4 py-2 font-medium text-slate-700 truncate max-w-[150px]" title={file.name}>{file.name}</td>
                                                <td className="px-4 py-2 text-right text-slate-600">{file.recordCount}</td>
                                                <td className="px-4 py-2 text-right text-slate-400 text-xs">
                                                    {new Date(file.processedAt).toLocaleDateString()} {new Date(file.processedAt).getHours()}:{new Date(file.processedAt).getMinutes().toString().padStart(2, '0')}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                        </div>
                        <div className="p-4 bg-slate-50 border-t border-slate-100 rounded-b-xl flex justify-between items-center">
                            <button onClick={() => {
                                if(confirm("¿Borrar historial?")) { setFileHistory([]); }
                            }} className="text-xs text-red-500 hover:text-red-700">Limpiar Historial</button>
                            <button onClick={() => setShowHistory(false)} className="px-4 py-2 bg-white border border-slate-200 rounded-lg text-xs font-bold hover:bg-slate-50">
                                Cerrar
                            </button>
                        </div>
                    </div>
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