import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Calculator,
  Crosshair,
  FlipHorizontal2,
  Gamepad2,
  Grid3X3,
  Lock,
  PieChart,
  Search,
  Sparkles,
  Sun,
  Car,
  Keyboard,
} from 'lucide-react';
import { MODULES_REGISTRY } from '../../../data/modulesRegistry';
import { getGameCatalog } from '../../courses/services/courseService';
import { BackendGame } from '../../courses/types';

export type GameCategoryFilter = 'all' | 'fractions' | 'geometry' | 'arithmetic' | 'physics';

interface GamesLibraryViewProps {
  initialCategory?: GameCategoryFilter;
  onSelectModule: (moduleId: string) => void;
  onBackToHub: () => void;
}

const ICON_MAP: Record<string, React.ElementType> = {
  PieChart,
  Grid3X3,
  FlipHorizontal2,
  Calculator,
  Crosshair,
  Sun,
  Car,
  Sparkles,
};

export const GamesLibraryView: React.FC<GamesLibraryViewProps> = ({
  initialCategory = 'all',
  onSelectModule,
  onBackToHub,
}) => {
  const [games, setGames] = useState<BackendGame[]>([]);
  const [category, setCategory] = useState<GameCategoryFilter>(initialCategory);
  const [search, setSearch] = useState('');
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let active = true;
    getGameCatalog()
      .then((list) => {
        if (active) setGames(list);
      })
      .catch(() => {
        if (!active) return;
        setGames(
          MODULES_REGISTRY.map((m, idx) => ({
            id: m.id,
            number: m.number,
            title: m.title,
            subtitle: m.subtitle,
            description: m.description,
            grade: m.grade,
            category: m.category,
            categoryLabel: m.categoryLabel,
            badge: m.badge,
            iconName: m.iconName,
            colorScheme: m.colorScheme,
            features: m.features,
            shortcut: m.shortcut,
            accessTier: 'free',
            isPublished: true,
            sortOrder: idx + 1,
          }))
        );
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Keyboard shortcuts [1-7] to launch games directly from this screen
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (/^[1-7]$/.test(e.key)) {
        const matched = games.find((g) => g.shortcut === e.key) || games[Number(e.key) - 1];
        if (matched) {
          e.preventDefault();
          onSelectModule(matched.id);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [games, onSelectModule]);

  const filtered = games.filter((g) => {
    const matchesCat = category === 'all' || g.category === category;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      g.title.toLowerCase().includes(q) ||
      (g.subtitle || '').toLowerCase().includes(q) ||
      (g.description || '').toLowerCase().includes(q);
    return matchesCat && matchesSearch;
  });

  const categories: { id: GameCategoryFilter; label: string }[] = [
    { id: 'all', label: 'All Games' },
    { id: 'fractions', label: 'Fractions' },
    { id: 'geometry', label: 'Geometry' },
    { id: 'arithmetic', label: 'Arithmetic' },
    { id: 'physics', label: 'Physics' },
  ];

  return (
    <motion.div
      initial={{ backgroundColor: '#ffffff' }}
      animate={{ backgroundColor: '#F5F5F0' }}
      transition={{ duration: 0.45, ease: [0.23, 1, 0.32, 1] }}
      className="min-h-screen bg-[#F5F5F0] text-slate-900 pb-32 pt-8 px-4 sm:px-6 lg:px-8 retro-paper-grid relative overflow-hidden"
    >
      {/* Smooth editorial-to-retro entrance wash */}
      <motion.div
        initial={{ opacity: 0.85, scaleY: 1 }}
        animate={{ opacity: 0, scaleY: 0 }}
        transition={{ duration: 0.45, ease: [0.23, 1, 0.32, 1] }}
        style={{ transformOrigin: 'top' }}
        className="pointer-events-none fixed inset-0 z-30 bg-gradient-to-b from-slate-900 via-emerald-950/80 to-transparent"
      />
      <div className="max-w-7xl mx-auto">
        {/* Retro Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
          <div>
            <button
              onClick={onBackToHub}
              className="retro-btn inline-flex items-center gap-2 text-xs font-mono font-bold uppercase text-black bg-white border-2 border-black px-3.5 py-1.5 rounded-lg shadow-[3px_3px_0px_#000] hover:bg-[#FFF9E6] active:scale-[0.98] cursor-pointer mb-4"
            >
              <ArrowLeft className="w-3.5 h-3.5 stroke-[2.5]" />
              Back to Home
            </button>
            <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-black uppercase flex items-center gap-3">
              <span className="w-10 h-10 rounded-xl bg-[#FFD166] border-2 border-black shadow-[3px_3px_0px_#000] flex items-center justify-center shrink-0">
                <Gamepad2 className="w-6 h-6 text-black" />
              </span>
              <span>Featured STEM Modules &amp; Games</span>
            </h1>
            <p className="text-xs sm:text-sm font-mono text-slate-700 mt-2 max-w-2xl flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#FFFDF5] border-2 border-black rounded-md font-bold">
                <Keyboard className="w-3.5 h-3.5" />
                Press <kbd className="px-1.5 py-0.5 bg-black text-[#FFD166] rounded text-[11px]">1</kbd>–
                <kbd className="px-1.5 py-0.5 bg-black text-[#FFD166] rounded text-[11px]">7</kbd> to launch
              </span>
              <span>or use the floating dock below • Press <kbd className="px-1.5 py-0.5 bg-white border border-black rounded text-[11px]">Ctrl+K</kbd> to search</span>
            </p>
          </div>

          {/* Retro Search */}
          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-black absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search modules..."
              className="w-full pl-10 pr-4 py-2.5 bg-white border-2 border-black rounded-xl text-xs font-mono font-bold shadow-[3px_3px_0px_#000] focus:outline-none focus:ring-2 focus:ring-[#FFD166]"
            />
          </div>
        </div>

        {/* Retro Category Filter Tabs */}
        <div className="flex flex-wrap items-center gap-2.5 mb-8">
          {categories.map((cat) => (
            <button
              key={cat.id}
              onClick={() => setCategory(cat.id)}
              className={`px-4 py-2 rounded-lg text-xs font-mono font-black uppercase border-2 border-black transition-all duration-150 active:scale-[0.98] cursor-pointer ${
                category === cat.id
                  ? 'bg-[#FFD166] text-black shadow-[3px_3px_0px_#000] -translate-y-0.5'
                  : 'bg-white text-slate-700 hover:bg-[#FFFDF5] shadow-[2px_2px_0px_#000]'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* Retro Games Grid */}
        {isLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-64 rounded-2xl bg-white border-3 border-black shadow-[4px_4px_0px_#000] animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-white border-3 border-black rounded-2xl p-12 text-center font-mono font-bold text-slate-700 shadow-[4px_4px_0px_#000]">
            No modules matched your filter.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filtered.map((game) => {
              const IconComp = ICON_MAP[game.iconName] || Gamepad2;
              const accentColor = game.colorScheme?.primary || '#FFD166';
              return (
                <div
                  key={game.id}
                  onClick={() => onSelectModule(game.id)}
                  className="group bg-[#FFFDF5] rounded-2xl border-3 border-black shadow-[5px_5px_0px_#000] hover:shadow-[7px_7px_0px_#000] hover:-translate-y-1 transition-all duration-200 flex flex-col justify-between cursor-pointer overflow-hidden"
                >
                  {/* Retro Color Header Strip */}
                  <div>
                    <div
                      className="px-5 py-3.5 border-b-2 border-black flex items-center justify-between"
                      style={{ backgroundColor: accentColor }}
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="w-8 h-8 rounded-lg bg-white border-2 border-black flex items-center justify-center shadow-[1px_1px_0px_#000]">
                          <IconComp className="w-4 h-4 text-black" />
                        </span>
                        <span className="font-mono font-black text-xs bg-black text-white px-2 py-0.5 rounded">
                          MOD {game.number}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {game.shortcut && (
                          <kbd className="text-[11px] font-mono font-black px-2 py-0.5 bg-white border-2 border-black rounded shadow-[1px_1px_0px_#000]">
                            [{game.shortcut}]
                          </kbd>
                        )}
                        <span
                          className={`text-[10px] font-mono font-black uppercase px-2 py-0.5 rounded border border-black inline-flex items-center gap-1 ${
                            game.accessTier === 'paid'
                              ? 'bg-amber-200 text-black'
                              : 'bg-emerald-300 text-black'
                          }`}
                        >
                          {game.accessTier === 'paid' && <Lock className="w-3 h-3" />}
                          {game.accessTier === 'paid' ? 'Paid' : 'Free'}
                        </span>
                      </div>
                    </div>

                    {/* Card Body */}
                    <div className="p-5">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <h2 className="text-lg font-black text-black tracking-tight">
                          {game.title}
                        </h2>
                      </div>
                      {game.subtitle && (
                        <p className="text-xs font-mono font-bold text-slate-600">{game.subtitle}</p>
                      )}
                      {game.description && (
                        <p className="text-xs text-slate-700 mt-3 line-clamp-2 leading-relaxed">
                          {game.description}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Card Footer */}
                  <div className="px-5 py-3.5 bg-white border-t-2 border-black/15 flex items-center justify-between">
                    <span className="text-[11px] font-mono font-bold text-slate-600">
                      {game.grade || game.categoryLabel || game.category}
                    </span>
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#06D6A0] border-2 border-black text-xs font-mono font-black text-black shadow-[2px_2px_0px_#000] group-hover:bg-[#05c492]">
                      Play Game
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </motion.div>
  );
};
