import React, { useState } from 'react';
import { motion } from 'motion/react';
import {
  Home,
  PieChart,
  Grid3X3,
  FlipHorizontal2,
  Calculator,
  Crosshair,
  Sun,
  Car,
  Search,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { MODULES_REGISTRY } from '../data/modulesRegistry';

interface NavigationDockProps {
  activeModule: string | null;
  onSelectModule: (id: string | null) => void;
  onOpenCommandPalette: () => void;
}

const ICON_MAP: Record<string, React.ElementType> = {
  Home,
  PieChart,
  Grid3X3,
  FlipHorizontal2,
  Calculator,
  Crosshair,
  Sun,
  Car,
};

export const NavigationDock: React.FC<NavigationDockProps> = ({
  activeModule,
  onSelectModule,
  onOpenCommandPalette,
}) => {
  const [isCollapsed, setIsCollapsed] = useState(false);

  if (isCollapsed) {
    return (
      <div className="fixed bottom-3 left-3 sm:bottom-5 sm:left-6 z-50 pointer-events-none">
        <button
          type="button"
          onClick={() => setIsCollapsed(false)}
          className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border-2 border-black bg-[#FFFDF5] text-black text-xs font-mono font-bold shadow-[3px_3px_0px_#000] hover:bg-[#FFD166] cursor-pointer"
          aria-label="Expand quick module dock"
        >
          <ChevronUp className="w-3.5 h-3.5" />
          <span>Dock</span>
        </button>
      </div>
    );
  }

  return (
    <div className="fixed bottom-3 sm:bottom-5 md:bottom-6 inset-x-0 z-50 px-2 sm:px-4 flex justify-center pointer-events-none">
      <motion.nav
        initial={{ y: 40, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 350, damping: 25 }}
        aria-label="Quick module dock"
        className="pointer-events-auto retro-dock max-w-full px-2 sm:px-3 py-1.5 sm:py-2 rounded-xl flex items-center gap-1 sm:gap-2 border-2 sm:border-3 border-black bg-[#FFFDF5] shadow-[3px_3px_0px_#000] sm:shadow-[5px_5px_0px_#000]"
      >
        {/* Games Studio button */}
        <DockItem
          icon={Home}
          label="Games Studio"
          shortcut="Esc"
          isActive={activeModule === null}
          onClick={() => onSelectModule(null)}
          color="#FFD166"
        />

        <div className="w-0.5 h-5 sm:h-6 bg-black/20 mx-0.5 shrink-0" />

        {/* Modules items */}
        {MODULES_REGISTRY.map((mod) => {
          const IconComp = ICON_MAP[mod.iconName] || PieChart;
          return (
            <DockItem
              key={mod.id}
              icon={IconComp}
              label={mod.title}
              shortcut={mod.shortcut}
              isActive={activeModule === mod.id}
              onClick={() => onSelectModule(mod.id)}
              color={mod.colorScheme.primary}
            />
          );
        })}

        <div className="w-0.5 h-5 sm:h-6 bg-black/20 mx-0.5 shrink-0" />

        {/* Command palette search button */}
        <DockItem
          icon={Search}
          label="Search Modules"
          shortcut="Ctrl+K"
          isActive={false}
          onClick={onOpenCommandPalette}
          color="#E2E8F0"
        />

        <button
          type="button"
          onClick={() => setIsCollapsed(true)}
          className="p-1.5 rounded-lg hover:bg-black/10 text-slate-700 cursor-pointer"
          title="Minimize dock"
          aria-label="Minimize quick module dock"
        >
          <ChevronDown className="w-4 h-4" />
        </button>
      </motion.nav>
    </div>
  );
};

interface DockItemProps {
  icon: React.ElementType;
  label: string;
  shortcut: string;
  isActive: boolean;
  onClick: () => void;
  color: string;
}

const DockItem: React.FC<DockItemProps> = ({
  icon: Icon,
  label,
  shortcut,
  isActive,
  onClick,
  color,
}) => {
  const [showTooltip, setShowTooltip] = useState(false);

  return (
    <motion.button
      whileHover={{ scale: 1.12, y: -2 }}
      whileTap={{ scale: 0.92 }}
      transition={{ type: 'spring', stiffness: 400, damping: 20 }}
      onClick={onClick}
      onMouseEnter={() => setShowTooltip(true)}
      onMouseLeave={() => setShowTooltip(false)}
      onFocus={() => setShowTooltip(true)}
      onBlur={() => setShowTooltip(false)}
      className={`relative shrink-0 group p-1 sm:p-2 rounded-lg transition-all flex items-center justify-center border-2 cursor-pointer ${
        isActive
          ? 'border-black text-black shadow-[2px_2px_0px_#000]'
          : 'border-transparent text-slate-700 hover:text-black hover:border-black/50 hover:bg-[#FFF9E6]'
      }`}
      style={{
        backgroundColor: isActive ? color : undefined,
      }}
      aria-label={label}
    >
      <Icon className="w-4 h-4 sm:w-5 sm:h-5 stroke-[2.2]" />

      {/* Retro Tooltip Sticky Note (desktop hover/focus) */}
      {showTooltip && (
        <div
          aria-hidden="true"
          className="hidden sm:flex absolute -top-11 left-1/2 -translate-x-1/2 px-2.5 py-1 bg-[#FEF08A] border-2 border-black text-black text-xs font-mono font-bold rounded shadow-[2px_2px_0px_#000] pointer-events-none whitespace-nowrap items-center gap-1.5"
        >
          <span>{label}</span>
          <span className="text-[10px] bg-black text-white px-1 py-0.2 rounded font-mono">
            {shortcut}
          </span>
        </div>
      )}
    </motion.button>
  );
};
