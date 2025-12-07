
import React, { useState, useMemo } from 'react';
import { VoterRecord } from '../types';
import { Search, Download, ChevronLeft, ChevronRight, Filter, ArrowUpDown } from 'lucide-react';

interface DataTableProps {
  data: VoterRecord[];
  onExport: () => void;
}

type SortField = 'orderNumber' | 'fullName' | 'idNumber' | 'address' | 'birthYear';
type SortDirection = 'asc' | 'desc';

export const DataTable: React.FC<DataTableProps> = ({ data, onExport }) => {
  // State for Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [filterIdType, setFilterIdType] = useState<string>('all');
  
  // State for Sorting
  const [sortField, setSortField] = useState<SortField>('orderNumber');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');

  // State for Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const rowsPerPage = 15;

  // Extract unique ID types for filter dropdown
  const uniqueIdTypes = useMemo(() => {
    const types = new Set(data.map(d => d.idType).filter(Boolean));
    return Array.from(types).sort();
  }, [data]);

  const inferGender = (fullName: string): string => {
      try {
        const parts = fullName.split(',');
        if (parts.length > 1) {
            const firstName = parts[1].trim().split(' ')[0].toUpperCase();
            return firstName.endsWith('A') ? 'Femenino' : 'Masculino';
        }
      } catch (e) {}
      return 'Masculino';
  };

  // Main Data Processing logic (Filter -> Sort -> Paginate)
  const processedData = useMemo(() => {
    let result = [...data];

    // 1. Filtering
    result = result.filter(record => {
      const matchesSearch = 
        record.fullName.toLowerCase().includes(searchTerm.toLowerCase()) ||
        record.idNumber.includes(searchTerm) ||
        record.address.toLowerCase().includes(searchTerm.toLowerCase());

      const matchesIdType = 
        filterIdType === 'all' ? true : 
        record.idType === filterIdType;

      return matchesSearch && matchesIdType;
    });

    // 2. Sorting
    result.sort((a, b) => {
      let valA = a[sortField];
      let valB = b[sortField];

      // Numerical sort for Order and Year
      if (sortField === 'orderNumber' || sortField === 'birthYear') {
          return sortDirection === 'asc' 
            ? parseInt(valA) - parseInt(valB)
            : parseInt(valB) - parseInt(valA);
      }

      // String sort
      valA = valA.toString().toLowerCase();
      valB = valB.toString().toLowerCase();

      if (valA < valB) return sortDirection === 'asc' ? -1 : 1;
      if (valA > valB) return sortDirection === 'asc' ? 1 : -1;
      return 0;
    });

    return result;
  }, [data, searchTerm, filterIdType, sortField, sortDirection]);

  // Pagination Logic
  const totalPages = Math.ceil(processedData.length / rowsPerPage);
  const paginatedData = processedData.slice(
    (currentPage - 1) * rowsPerPage,
    currentPage * rowsPerPage
  );

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
    setCurrentPage(1); // Reset to page 1 on sort
  };

  const handlePageChange = (newPage: number) => {
    if (newPage >= 1 && newPage <= totalPages) {
      setCurrentPage(newPage);
    }
  };

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-100 overflow-hidden flex flex-col h-[800px]">
      {/* 1. Top Bar: Filters & Actions */}
      <div className="p-4 border-b border-slate-100 bg-slate-50 space-y-4">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
           <h3 className="font-bold text-slate-800 flex items-center gap-2">
              <Filter className="w-4 h-4 text-slate-500" />
              Explorador de Datos
           </h3>
           <button 
              onClick={onExport}
              className="flex items-center space-x-2 px-4 py-2 bg-slate-900 text-white rounded-lg text-xs font-medium hover:bg-slate-800 transition-colors"
            >
              <Download className="w-3 h-3" />
              <span>Exportar Filtrados CSV</span>
            </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            {/* Search */}
            <div className="relative col-span-1 md:col-span-3">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-slate-400 w-4 h-4" />
              <input 
                type="text" 
                placeholder="Buscar por Nombre, DNI o Calle..."
                className="w-full pl-10 pr-4 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
                value={searchTerm}
                onChange={(e) => { setSearchTerm(e.target.value); setCurrentPage(1); }}
              />
            </div>
            
            {/* ID Type Filter */}
            <select 
                className="px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white focus:ring-2 focus:ring-blue-500 outline-none"
                value={filterIdType}
                onChange={(e) => { setFilterIdType(e.target.value); setCurrentPage(1); }}
            >
                <option value="all">Tipo DNI: Todos</option>
                {uniqueIdTypes.map(type => (
                    <option key={type} value={type}>{type}</option>
                ))}
            </select>
        </div>
      </div>
      
      {/* 2. Table Data */}
      <div className="flex-1 overflow-auto custom-scrollbar">
        <table className="w-full text-sm text-left relative">
          <thead className="text-xs text-slate-500 uppercase bg-slate-50 sticky top-0 z-10 shadow-sm">
            <tr>
              <th onClick={() => handleSort('orderNumber')} className="px-6 py-3 font-medium cursor-pointer hover:bg-slate-100 group">
                <div className="flex items-center gap-1">Orden <ArrowUpDown className="w-3 h-3 opacity-0 group-hover:opacity-50" /></div>
              </th>
              <th onClick={() => handleSort('fullName')} className="px-6 py-3 font-medium cursor-pointer hover:bg-slate-100 group">
                <div className="flex items-center gap-1">Nombre Completo <ArrowUpDown className="w-3 h-3 opacity-0 group-hover:opacity-50" /></div>
              </th>
              <th className="px-6 py-3 font-medium">Género</th>
              <th onClick={() => handleSort('idNumber')} className="px-6 py-3 font-medium cursor-pointer hover:bg-slate-100 group">
                <div className="flex items-center gap-1">DNI <ArrowUpDown className="w-3 h-3 opacity-0 group-hover:opacity-50" /></div>
              </th>
              <th className="px-6 py-3 font-medium">Tipo</th>
              <th onClick={() => handleSort('address')} className="px-6 py-3 font-medium cursor-pointer hover:bg-slate-100 group">
                <div className="flex items-center gap-1">Dirección <ArrowUpDown className="w-3 h-3 opacity-0 group-hover:opacity-50" /></div>
              </th>
              <th onClick={() => handleSort('birthYear')} className="px-6 py-3 font-medium cursor-pointer hover:bg-slate-100 group">
                 <div className="flex items-center gap-1">Año <ArrowUpDown className="w-3 h-3 opacity-0 group-hover:opacity-50" /></div>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-50">
            {paginatedData.length > 0 ? (
              paginatedData.map((record, index) => (
                <tr key={`${record.idNumber}-${index}`} className="hover:bg-blue-50/50 transition-colors">
                  <td className="px-6 py-3 font-medium text-slate-900">{record.orderNumber}</td>
                  <td className="px-6 py-3 text-slate-700 font-medium">{record.fullName}</td>
                  <td className="px-6 py-3 text-slate-600">
                     <span className={`px-2 py-0.5 rounded text-[10px] uppercase tracking-wider ${inferGender(record.fullName) === 'Femenino' ? 'bg-pink-100 text-pink-700' : 'bg-blue-100 text-blue-700'}`}>
                        {inferGender(record.fullName).substring(0, 1)}
                     </span>
                  </td>
                  <td className="px-6 py-3 font-mono text-slate-600">{record.idNumber}</td>
                  <td className="px-6 py-3 text-slate-600">
                    <span className="px-2 py-0.5 bg-slate-100 rounded text-[10px] uppercase tracking-wider">{record.idType || '-'}</span>
                  </td>
                  <td className="px-6 py-3 text-slate-600 max-w-xs truncate" title={record.address}>
                    {record.address}
                  </td>
                  <td className="px-6 py-3 text-slate-600">{record.birthYear}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={7} className="px-6 py-12 text-center text-slate-400">
                   <div className="flex flex-col items-center">
                      <Search className="w-8 h-8 mb-2 opacity-50" />
                      <p>No se encontraron registros con los filtros actuales.</p>
                   </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* 3. Pagination Footer */}
      <div className="px-6 py-3 border-t border-slate-100 bg-slate-50 flex flex-col sm:flex-row justify-between items-center gap-4 text-xs text-slate-600">
        <div>
           Mostrando {paginatedData.length} de {processedData.length} registros (Total: {data.length})
        </div>
        
        <div className="flex items-center gap-2">
            <button 
                onClick={() => handlePageChange(currentPage - 1)}
                disabled={currentPage === 1}
                className="p-1 rounded hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
                <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-medium">
                Página {currentPage} de {totalPages || 1}
            </span>
            <button 
                onClick={() => handlePageChange(currentPage + 1)}
                disabled={currentPage === totalPages || totalPages === 0}
                className="p-1 rounded hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
                <ChevronRight className="w-4 h-4" />
            </button>
        </div>
      </div>
    </div>
  );
};