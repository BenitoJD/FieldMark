
import React from 'react';
import { LucideIcon } from 'lucide-react';

interface DashboardCardProps {
  title: string;
  value: string | number;
  icon: LucideIcon;
  color: string;
  trend?: {
    value: number;
    isUp: boolean;
  };
  subtitle?: string;
}

const DashboardCard: React.FC<DashboardCardProps> = ({ title, value, icon: Icon, color, trend, subtitle }) => {
  return (
    <div className="bg-white p-4 sm:p-6 rounded-2xl shadow-sm border border-gray-100 flex flex-col justify-between gap-3 transition-transform hover:scale-[1.02] cursor-default">
      <div className="flex justify-between items-start gap-2">
        <div className={`p-2.5 sm:p-3 rounded-xl shrink-0 ${color} text-white`}>
          <Icon size={24} />
        </div>
        {trend && (
          <div className={`flex items-center shrink-0 text-xs sm:text-sm font-medium ${trend.isUp ? 'text-emerald-600' : 'text-rose-600'}`}>
            {trend.isUp ? '↑' : '↓'} {trend.value}%
          </div>
        )}
      </div>
      <div className="mt-1 min-w-0">
        <p className="text-sm text-gray-500 font-medium break-words">{title}</p>
        <h3 className="text-xl sm:text-2xl font-bold text-gray-900 mt-1 break-words">{value}</h3>
        {subtitle && <p className="text-xs text-gray-400 mt-1 break-words">{subtitle}</p>}
      </div>
    </div>
  );
};

export default DashboardCard;
