
import React from 'react';
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  Legend, 
  ResponsiveContainer,
  Cell
} from 'recharts';
import { ExtractionStats } from '../types';
import { MapPin, Users, Activity } from 'lucide-react';

interface StatsOverviewProps {
  stats: ExtractionStats;
}

export const StatsOverview: React.FC<StatsOverviewProps> = ({ stats }) => {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6 mb-8">
      
      {/* 1. Gender by Street (Stacked Bar) */}
      <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-100 flex flex-col xl:col-span-2">
        <div className="flex items-center gap-2 mb-4">
            <div className="bg-emerald-100 p-2 rounded-lg"><MapPin className="w-4 h-4 text-emerald-600" /></div>
            <h3 className="text-base font-semibold text-slate-800">Distribución de Género por Calles Principales</h3>
        </div>
        <div className="flex-1 min-h-[300px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={stats.genderByStreet}
              margin={{ top: 20, right: 30, left: 20, bottom: 5 }}
            >
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
              <XAxis dataKey="name" tick={{fontSize: 11}} interval={0} angle={-15} textAnchor="end" height={60} />
              <YAxis />
              <Tooltip 
                contentStyle={{ backgroundColor: '#fff', borderRadius: '8px', border: '1px solid #e2e8f0' }}
                cursor={{ fill: '#f8fafc' }}
              />
              <Legend verticalAlign="top" height={36}/>
              <Bar dataKey="male" name="Masculino" stackId="a" fill="#3b82f6" />
              <Bar dataKey="female" name="Femenino" stackId="a" fill="#ec4899" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 2. Gender Split (Simple Bar) */}
      <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-100 flex flex-col">
        <div className="flex items-center gap-2 mb-4">
            <div className="bg-pink-100 p-2 rounded-lg"><Activity className="w-4 h-4 text-pink-600" /></div>
            <h3 className="text-base font-semibold text-slate-800">Total por Género</h3>
        </div>
        <div className="flex-1 min-h-[200px] flex items-center justify-center">
            <ResponsiveContainer width="100%" height="100%">
                <BarChart data={[
                    { name: 'Masculino', value: stats.genderSplit.male },
                    { name: 'Femenino', value: stats.genderSplit.female }
                ]}>
                    <XAxis dataKey="name" />
                    <YAxis />
                    <Tooltip cursor={{fill: 'transparent'}} />
                    <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                        <Cell fill="#3b82f6" />
                        <Cell fill="#ec4899" />
                    </Bar>
                </BarChart>
            </ResponsiveContainer>
        </div>
      </div>

      {/* 3. Generation Distribution */}
      <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-100 flex flex-col md:col-span-2 xl:col-span-3">
         <div className="flex items-center gap-2 mb-4">
            <div className="bg-indigo-100 p-2 rounded-lg"><Users className="w-4 h-4 text-indigo-600" /></div>
            <h3 className="text-base font-semibold text-slate-800">Población por Generación</h3>
        </div>
        <div className="flex-1 min-h-[250px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={stats.byGeneration}
              margin={{ top: 20, right: 20, bottom: 20, left: 20 }}
            >
              <CartesianGrid stroke="#f1f5f9" vertical={false} />
              <XAxis dataKey="name" />
              <YAxis />
              <Tooltip />
              <Bar dataKey="total" name="Total Electores" fill="#6366f1" barSize={40} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
};